// 讀 Gmail 裡四家銀行的信用卡電子帳單（唯讀授權，不使用 Gmail 密碼）。
// 平常也只抓帳單：帳單是刷卡消費的依據；刷卡通知信日期常沒寫年份，又容易跟帳單重複。
import { googleClientId } from './config.js';
import * as db from './store.js';
import { askClaude } from './ai.js';
import { pdfToText } from './files.js';
import { BANKS, ACTIVE_BANKS, ymd, DEFAULT_CATEGORIES } from './parser.js';

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
let token = null, tokenExp = 0;

// 已知的銀行寄件者（含舊的消費通知寄件者，使用者若填了這些就不必再加一次）
const DEFAULT_QUERY = {
  台新: 'from:webmaster@bhurecv.taishinbank.com.tw subject:信用卡電子帳單 -subject:說明書',
  匯豐: '(from:noreply@messaging.hsbc.com.tw subject:消費通知) OR (from:cards@estatements.hsbc.com.tw subject:信用卡帳單)',
  聯邦: '(from:ub_notice@cards.ubot.com.tw subject:消費通知) OR (from:estatement@ebillv2.card.ubot.com.tw subject:信用卡電子帳單 -subject:入帳通知 -subject:繳款通知)',
  玉山: 'from:estatement@esunbank.com subject:信用卡電子帳單',
};

// 只抓每月帳單（帳單已經有全部明細，刷卡通知信就不用一封一封讀，也不會重複）
export const STATEMENT_QUERY = {
  台新: DEFAULT_QUERY.台新,
  匯豐: 'from:cards@estatements.hsbc.com.tw subject:信用卡帳單',
  聯邦: 'from:estatement@ebillv2.card.ubot.com.tw subject:信用卡電子帳單 -subject:入帳通知 -subject:繳款通知',
  玉山: DEFAULT_QUERY.玉山,
};

const pad = n => String(n).padStart(2, '0');

// 廣告信主旨常夾「消費通知」（例如「匯豐卡消費通知，線上分期好匯分」），不當成刷卡
export function isPromoMail(subject = '') {
  if (/帳單/.test(subject) && !/消費通知/.test(subject)) return false;
  return /好匯分|好滙分|線上分期|優惠|活動|行銷|廣告/.test(subject);
}
// 只匯帳單：有 PDF，或主旨寫帳單。消費通知、廣告信都不匯
export function shouldImportMail(subject = '', hasPdf = false) {
  if (isPromoMail(subject)) return false;
  return hasPdf || /帳單/.test(subject);
}

// 信件寄出日（用 Date 標頭；沒有就用 Gmail 的 internalDate）
export function mailYmd(msg) {
  const raw = (msg.payload?.headers || []).find(h => h.name === 'Date')?.value;
  const d = raw ? new Date(raw) : new Date(+msg.internalDate || Date.now());
  return isNaN(d) ? ymd(new Date()) : ymd(d);
}

// 通知信常只寫 12/01：年份看這封信寄出的那天，寄出日之後的月日算去年（1 月讀到 12 月的信 → 去年 12 月）
export function ymdWithMailYear(month, day, sentYmd) {
  const [sy, sm, sd] = sentYmd.split('-').map(Number);
  let y = sy;
  const cand = Date.UTC(y, month - 1, day), sent = Date.UTC(sy, sm - 1, sd);
  if (cand - sent > 2 * 864e5) y -= 1;
  else if (sent - cand > 300 * 864e5) y += 1;
  return `${y}-${pad(month)}-${pad(day)}`;
}
export function fixNotifyDates(items, text, sentYmd) {
  const md = [...String(text).matchAll(/(\d{1,2})\/(\d{1,2})(?!\d)/g)].map(m => [+m[1], +m[2]]);
  return items.map(it => {
    const hit = md.find(([m, d]) => (it.date || '').slice(5) === `${pad(m)}-${pad(d)}`) || md[0];
    const m = hit ? hit[0] : +(it.date || '').slice(5, 7), d = hit ? hit[1] : +(it.date || '').slice(8, 10);
    if (!m || !d) return it;
    return { ...it, date: ymdWithMailYear(m, d, sentYmd) };
  });
}

// 通知信日期若被寫成隔年（2027-12-01），對帳單期間時把年份扳回期間內的那一年
export function dateInRange(date, from, to) {
  if (!date || !from || !to) return false;
  if (date >= from && date <= to) return true;
  const md = date.slice(5);
  for (const y of [from.slice(0, 4), to.slice(0, 4)]) {
    const shifted = `${y}-${md}`;
    if (shifted >= from && shifted <= to) return true;
  }
  return false;
}

export function statementClose(subject, text, sentYmd) {
  const blob = `${subject}\n${text}`;
  let m = blob.match(/結帳日[期]?[:：\s]*(\d{2,4})[\/\-年.](\d{1,2})[\/\-月.](\d{1,2})/);
  if (m) {
    let y = +m[1]; if (y < 1911) y += 1911;
    return `${y}-${pad(+m[2])}-${pad(+m[3])}`;
  }
  m = String(subject).match(/(\d{2,4})\s*年\s*(\d{1,2})\s*月/);
  if (m) {
    let y = +m[1]; if (y < 1911) y += 1911;
    return `${y}-${pad(+m[2])}-01`;
  }
  return sentYmd || '';
}
const INST = /分期|第\s*\d+\s*期|\d+\s*[\/／]\s*\d+\s*期/;
export function isInstallmentItem(it, text) {
  if (INST.test(it.note || '') || INST.test(it.title || '')) return true;
  const amt = String(it.amount);
  return String(text || '').split(/\n/).some(l => (l.includes(amt) || l.replace(/,/g, '').includes(amt)) && INST.test(l));
}
// 分期常被記成原始消費日：改記在這期帳單的結帳日（或帳單月份），才會出現在被請款的那個月
export function fixInstallmentDates(items, text, subject, sentYmd) {
  const close = statementClose(subject, text, sentYmd), billYm = (close || '').slice(0, 7);
  if (!billYm) return items;
  const hasClose = /結帳日/.test(`${subject}\n${text}`);
  return items.map(it => {
    if (!isInstallmentItem(it, text)) return it;
    if ((it.date || '').slice(0, 7) === billYm) return it;
    if (it.date && it.date.slice(0, 7) > billYm) return it;
    const date = hasClose && close.length === 10 ? close : `${billYm}-${(it.date || '01').slice(8) || '01'}`;
    return { ...it, date };
  });
}

// 帳單來了：同一期間、同一家卡的舊刷卡通知要換掉（年份差一年也算同一期間）
export function notifyIdsToReplace(existing, bank, from, to) {
  return existing.filter(t => t.source === 'Gmail' && (t.externalId || '').includes('#notify#') && t.account === bank && dateInRange(t.date, from, to)).map(t => t.id);
}

// 國外消費帳單常把國別代碼（GBR、IRL、USA）當成店名；這種不能當完整商家
export const isWeakMerchant = s => {
  const t = String(s || '').trim();
  return !t || /^[A-Z]{3}$/.test(t);
};
const amountInLine = (line, amount) => {
  const n = String(Math.round(+amount || 0));
  return n !== '0' && new RegExp(`(?:^|[^\\d])${n}(?:[^\\d]|$)`).test(String(line).replace(/,/g, ''));
};
const dateBits = date => {
  if (!date || date.length < 10) return [];
  const m = +date.slice(5, 7), d = +date.slice(8, 10);
  return [date, date.replace(/-/g, '/'), `${m}/${d}`, `${date.slice(5, 7)}/${date.slice(8, 10)}`, `${m}月${d}日`];
};
function cleanMerchantLine(line, amount) {
  let s = String(line || '');
  s = s.replace(/\d{4}[\/\-.年]\d{1,2}[\/\-.月]\d{1,2}日?/g, ' ');
  s = s.replace(/\b\d{1,2}[\/\-]\d{1,2}\b/g, ' ');
  s = s.replace(/NT\$?\s*[\d,]+/gi, ' ').replace(/TWD\s*[\d,]+/gi, ' ');
  const n = Math.round(+amount || 0);
  if (n) {
    s = s.replace(new RegExp(n.toLocaleString('en-US').replace(/,/g, ',?'), 'g'), ' ');
    s = s.replace(new RegExp(`\\b${n}\\b`, 'g'), ' ');
  }
  return s.replace(/\s+/g, ' ').trim();
}
// 找出這筆在帳單上的原始那一行（分期改日期後，改用金額＋店名對）
export function statementLineRaw(it, text) {
  const lines = String(text || '').split(/\n/);
  const bits = dateBits(it.date);
  const keys = [it.note, it.merchant, it.title].map(s => String(s || '').trim()).filter(s => s && !isWeakMerchant(s));
  const header = /結帳日|本期應繳|上期餘額|繳款截止|最低應繳/;
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], prev = lines[i - 1] || '';
    if (!amountInLine(line, it.amount) || header.test(line)) continue;
    hits.push(line);
    if (prev && !amountInLine(prev, it.amount) && !header.test(prev) && (bits.some(d => prev.includes(d)) || keys.some(k => prev.toLowerCase().includes(k.toLowerCase())))) hits.push(`${prev}\n${line}`);
  }
  const named = hits.filter(l => keys.some(k => l.toLowerCase().includes(k.toLowerCase())));
  const dated = hits.filter(l => bits.some(d => l.includes(d)));
  return named.find(l => dated.includes(l)) || named[0] || dated[0] || hits[0] || '';
}
// 從帳單原文找出這筆的完整商店說明（含店名，不只國別）
export function merchantFromStatement(it, text) {
  const desc = cleanMerchantLine(statementLineRaw(it, text), it.amount);
  return isWeakMerchant(desc) ? '' : desc;
}
// 備註留下帳單原文；已經有同一段就不重複貼
export function memoWithStatementLine(memo, line) {
  const raw = String(line || '').trim(), cur = String(memo || '');
  if (!raw) return cur;
  if (cur.includes(raw)) return cur;
  return cur ? `${cur}\n${raw}` : raw;
}
export function pickMerchant(it, text) {
  const merchant = String(it.merchant || it.note || '').trim();
  const title = String(it.title || '').trim();
  let note = merchant || title;
  if (isWeakMerchant(note) && title && !isWeakMerchant(title)) note = title;
  const fromLine = merchantFromStatement(it, text);
  if (fromLine && (isWeakMerchant(note) || (note && fromLine.toLowerCase().includes(note.toLowerCase()) && fromLine.length > note.length + 2))) note = fromLine;
  return note || merchant || title;
}

// 只有明確的廣告扣款才算廣告費；單有 Google（Google Pay、Google Play）不算
export function isAdSpend(text) {
  const t = String(text || '');
  if (/GOOGLE\s*\*?\s*ADS|GOOGLEADS|GOOGLE\s*ADWORDS|\bADWORDS\b/i.test(t)) return true;
  if (/FACEBK|FACEBOOK|META\s*\*?\s*ADS|FB\s*\*?\s*ADS/i.test(t)) return true;
  return false;
}
const LOOSE_AD_KW = /^(google|google pay|googleplay|google play)$/i;
// 匯入分類：廣告只認明確商家；關鍵字對得到才用該分類；否則待確認，不猜
export function categorizeImport(note, kind, categories = DEFAULT_CATEGORIES) {
  const text = String(note || ''), k = kind === 'income' ? 'income' : 'expense';
  const cats = categories && categories.length ? categories : DEFAULT_CATEGORIES;
  if (k === 'expense' && isAdSpend(text) && cats.some(c => c.name === '廣告費')) return '廣告費';
  const list = cats.filter(c => (c.kind || 'expense') === k && c.name !== '待確認' && c.name !== '廣告費');
  for (const c of list) if ((c.keywords || []).some(w => w && text.toLowerCase().includes(w.toLowerCase()))) return c.name;
  const ad = cats.find(c => c.name === '廣告費' && (c.kind || 'expense') === k);
  if (ad && (ad.keywords || []).some(w => w && !LOOSE_AD_KW.test(w.trim()) && text.toLowerCase().includes(w.toLowerCase()))) return '廣告費';
  if (cats.some(c => c.name === '待確認')) return '待確認';
  return k === 'income' ? '其他收入' : '其他支出';
}
export function prepareImportedItems(items, text, categories) {
  return (items || []).map(it => {
    if (it.error) return it;
    const note = pickMerchant(it, text);
    const kind = it.type === 'income' || it.kind === 'income' ? 'income' : 'expense';
    const memo = memoWithStatementLine(it.memo, statementLineRaw(it, text));
    return { ...it, note, memo, category: categorizeImport(note, kind, categories) };
  });
}

let gis;
export function preload() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return gis ||= new Promise((ok, fail) => {
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client';
    s.onload = ok; s.onerror = () => { gis = null; fail(new Error('Google 登入元件載入失敗，請確認網路')); }; document.head.appendChild(s);
  });
}

// 要在按鈕被按下的當下呼叫，手機才不會擋掉授權視窗
export function connect() {
  if (!googleClientId) return Promise.reject(new Error('還沒設定 Google OAuth 用戶端 ID'));
  if (token && Date.now() < tokenExp) return Promise.resolve(token);
  const go = () => new Promise((ok, fail) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: googleClientId, scope: SCOPE,
      callback: r => {
        if (r.error) return fail(new Error('Gmail 授權失敗：' + r.error));
        token = r.access_token; tokenExp = Date.now() + (r.expires_in - 60) * 1000;
        db.saveSettings({ gmailLinked: true, gmailLinkedAt: new Date().toISOString() });
        ok(token);
      },
      error_callback: e => fail(new Error(e?.type === 'popup_closed' ? '授權視窗被關掉了' : e?.type === 'popup_failed_to_open' ? '授權視窗被擋住了，請允許彈出視窗後再按一次' : 'Gmail 授權失敗')),
    });
    client.requestAccessToken({ prompt: db.settings().gmailLinked ? '' : 'consent' });
  });
  return window.google?.accounts?.oauth2 ? go() : preload().then(go);
}

async function gget(path) {
  const r = await fetch(`${API}/${path}`, { headers: { Authorization: 'Bearer ' + token } });
  if (r.status === 401) { token = null; throw new Error('Gmail 授權過期，請再按一次「讀取 Gmail」'); }
  if (!r.ok) throw new Error('Gmail 讀取失敗');
  return r.json();
}
const b64 = s => atob(s.replace(/-/g, '+').replace(/_/g, '/'));
const utf8 = s => new TextDecoder().decode(Uint8Array.from(b64(s), c => c.charCodeAt(0)));
const htmlText = h => new DOMParser().parseFromString(h, 'text/html').body.innerText;

function walk(part, out = { text: '', html: '', pdfs: [] }) {
  if (part.mimeType === 'text/plain' && part.body?.data) out.text += utf8(part.body.data);
  else if (part.mimeType === 'text/html' && part.body?.data) out.html += utf8(part.body.data);
  else if (/pdf/i.test(part.mimeType) || /\.pdf$/i.test(part.filename || '')) out.pdfs.push(part);
  (part.parts || []).forEach(p => walk(p, out));
  return out;
}

// 同時處理幾封，比一封一封快很多
async function pool(list, n, fn) {
  const out = []; let i = 0;
  await Promise.all([...Array(Math.min(n, list.length))].map(async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); } }));
  return out;
}

// 繳款截止日一定在帳單月份後 0～2 個月；年份讀錯（例如 2025 年 9 月的帳單寫成 2026/11/13）就照主旨的年月改回來
function fixDue(subject, due) {
  const m = subject.match(/(\d{2,4})年\s*(\d{1,2})月/), d = (due || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || !d) return due;
  const y = +m[1] < 1911 ? +m[1] + 1911 : +m[1], start = y * 12 + +m[2] - 1;
  for (const yy of [+d[1], y, y + 1]) { // 先只改年份
    const gap = (yy * 12 + +d[2] - 1) - start;
    if (gap >= 0 && gap <= 2) return `${yy}-${d[2]}-${d[3]}`;
  }
  const k = start + 1; // 月份也不對：用帳單的下個月
  return `${Math.floor(k / 12)}-${String(k % 12 + 1).padStart(2, '0')}-${d[3]}`;
}

// 有些帳單 PDF 的明細會被讀成兩遍：每一筆都剛好出現偶數次、加起來是應繳金額的兩倍，就只留一半
function undoubled(items) {
  const key = it => [it.kind, it.date, it.amount, it.merchant || it.title].join('|');
  const spend = items.filter(it => it.kind !== 'transfer'), bill = items.find(it => it.kind === 'transfer');
  const count = {}; spend.forEach(it => count[key(it)] = (count[key(it)] || 0) + 1);
  if (!spend.length || !Object.values(count).every(n => n % 2 === 0)) return items;
  const total = l => l.reduce((s, it) => s + (it.kind === 'income' ? -it.amount : it.amount), 0);
  const seen = {}, half = spend.filter(it => (seen[key(it)] = (seen[key(it)] || 0) + 1) <= count[key(it)] / 2);
  if (bill && Math.abs(total(spend) - bill.amount) < Math.abs(total(half) - bill.amount)) return items;
  return bill ? [...half, bill] : half;
}

/** 讀最近 days 天的銀行信，回傳待確認的消費清單；history＝改抓 days 天以前的所有帳單 */
export async function fetchCardTransactions(days = 40, onProgress = () => {}, history = false) {
  await connect();
  const accounts = db.all('accounts');
  const done = new Set(db.all('transactions').map(t => t.externalId).filter(Boolean).map(x => x.split('#')[0]));
  const pw = db.settings().pdfPasswords || {};
  const jobs = [];
  for (const bank of ACTIVE_BANKS) {
    // 使用者填的寄件者：去掉 < > 空白，已經在預設清單裡的就不重複加
    const extra = (accounts.find(a => a.name === bank)?.sender || '').replace(/[<>\s]/g, '').split(/[,，;；]/)
      .filter(s => s.includes('@') && !DEFAULT_QUERY[bank].includes(s) && !STATEMENT_QUERY[bank].includes(s));
    const q = history ? `(${STATEMENT_QUERY[bank]}) older_than:${days}d`
      : `(${STATEMENT_QUERY[bank]})${extra.map(s => ` OR from:${s}`).join('')} newer_than:${days}d`;
    let page = '';
    do { // 一頁最多 100 封，以前的帳單可能好幾年份，要一頁一頁翻
      const list = await gget(`messages?maxResults=100&q=${encodeURIComponent(q)}${page ? '&pageToken=' + page : ''}`);
      for (const { id } of list.messages || []) if (!done.has(id)) jobs.push({ bank, id });
      page = history ? list.nextPageToken : '';
    } while (page);
  }
  if (history) onProgress(`找到 ${jobs.length} 份以前的帳單`);
  if (!jobs.length) return { items: [], bills: [], replaceIds: [] };
  let finished = 0;
  onProgress(`找到 ${jobs.length} 封銀行信，整理中…`);
  // 帳單密碼：身分證字號第一碼大寫、小寫都試
  const pwVariants = bank => { const p = pw[bank] || pw.all || ''; return [p, p.charAt(0).toUpperCase() + p.slice(1), p.charAt(0).toLowerCase() + p.slice(1), p.toUpperCase()].filter(Boolean); };
  const bills = [];
  const results = await pool(jobs, 4, async ({ bank, id }) => {
    try {
      const msg = await gget(`messages/${id}?format=full`);
      const parts = walk(msg.payload);
      const subject = (msg.payload.headers || []).find(h => h.name === 'Subject')?.value || '';
      if (!shouldImportMail(subject, parts.pdfs.length > 0)) return [];
      const sent = mailYmd(msg);
      let task = 'notify', text = `${subject}\n${parts.text || htmlText(parts.html)}`;
      if (parts.pdfs.length) {
        const att = parts.pdfs[0];
        const data = att.body.attachmentId ? (await gget(`messages/${id}/attachments/${att.body.attachmentId}`)).data : att.body.data;
        const buf = Uint8Array.from(b64(data), c => c.charCodeAt(0)).buffer;
        try { text = await pdfToText(buf, pwVariants(bank)); task = 'statement'; }
        catch (e) { return [{ error: `${bank}帳單（${subject}）：${e.message}`, externalId: id }]; }
      } else if (/帳單/.test(subject)) task = 'statement';
      if (task !== 'statement') return [];
      // 帳單另外要一筆「本期應繳總額」，卡費就照帳單上的金額；分期請用本期入帳日／結帳日
      const ask = `卡別：${bank}\n另外請在最後加一筆 kind=transfer、title=本期應繳總額、amount=本期應繳總金額（無需繳款填 0）、date=繳款截止日（YYYY-MM-DD）。\n分期付款（第N期、N/M期）的 date 請用本期入帳日或結帳日，不要用原始消費日。\nmerchant 請填帳單上的完整商店說明，國外消費不要只填國別代碼（例如 GBR、IRL、USA），要把店名一起留下。\n分類：只有明確的廣告扣款（GOOGLE*ADS、FACEBK／Facebook／Meta 廣告）才用廣告費；單有 Google（Google Pay、Google Play）不要當廣告費。判斷不了就填待確認。\n這封信的日期：${sent}\n帳單主旨：${subject}\n${text.slice(0, 55000)}`;
      let found = undoubled(await askClaude(task, ask, sent));
      const out = [];
      found.forEach((it, i) => {
        if (it.kind === 'transfer') { bills.push({ bank, amount: it.amount, dueDate: fixDue(subject, it.date), subject, msgId: id }); return; }
        out.push({
          type: it.kind === 'income' ? 'income' : 'expense', amount: it.amount, date: it.date, time: it.time,
          category: it.category, account: bank, note: it.merchant || it.title, title: it.title, source: 'Gmail', externalId: `${id}#${task}#${i}`, kindOfMail: task,
        });
      });
      const cats = db.all('categories');
      return prepareImportedItems(fixInstallmentDates(out, text, subject, sent), text, cats.length ? cats : DEFAULT_CATEGORIES).map(({ title, ...rest }) => rest);
    } catch (e) { return [{ error: `${bank}：${e.message}`, externalId: id }]; }
    finally { onProgress(`整理中… ${++finished}／${jobs.length} 封`); }
  });
  let items = results.flat().filter(x => x.error || x.amount > 0);

  // 同一家銀行有帳單時，帳單期間內的刷卡通知就不另外算（避免重複），
  // 但通知信上有店名，帳單（例如匯豐）讀不到中文店名時，用通知信的店名補上
  const replaceIds = [];
  for (const bank of BANKS) {
    const st = items.filter(x => !x.error && x.account === bank && x.kindOfMail === 'statement');
    if (!st.length) continue;
    const dates = st.map(x => x.date).sort(), from = dates[0], to = dates[dates.length - 1];
    const inRange = x => x.account === bank && dateInRange(x.date, from, to);
    const notifs = [...items.filter(x => !x.error && x.kindOfMail === 'notify' && inRange(x)),
      ...db.all('transactions').filter(t => t.source === 'Gmail' && (t.externalId || '').includes('#notify#') && inRange(t))];
    for (const s of st) {
      if (/[一-龥a-zA-Z]{2}/.test(s.note || '')) continue;
      const hit = notifs.find(n => Math.abs(n.amount - s.amount) <= Math.max(3, s.amount * 0.05) && (Math.abs(new Date(n.date) - new Date(s.date)) <= 4 * 864e5 || n.date.slice(5) === s.date.slice(5)));
      if (hit) { s.note = hit.note; s.category = hit.category; }
    }
    items = items.filter(x => !(x.kindOfMail === 'notify' && inRange(x)));
    replaceIds.push(...notifyIdsToReplace(db.all('transactions'), bank, from, to));
  }
  return { items, bills, replaceIds };
}
