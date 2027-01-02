// 存檔與統計：工作配對、當天成本、每月報表、卡費。
import * as db from './store.js';
import { DEFAULT_CATEGORIES, DEFAULT_CODES, BANKS, ymd, parseCode, parseLine } from './parser.js';
const addDay = s => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + 1); return ymd(d); };

export const codeInfo = raw => { const c = parseCode(raw || ''); return { truck: c.truck, services: c.services }; };

export const ACCOUNTS = [
  { id: 'cash', name: '現金', kind: '現金', use: '混用' },
  { id: 'bank', name: '銀行戶頭', kind: '銀行', use: '混用' },
  ...BANKS.map(b => ({ id: 'card-' + b, name: b, kind: '信用卡', use: '混用', sender: '' })),
];

// 第一次使用時放入預設資料
export async function seed() {
  if (!db.all('accounts').length) await db.addMany('accounts', ACCOUNTS);
  if (!db.all('categories').length) await db.addMany('categories', DEFAULT_CATEGORIES.map((c, i) => ({ ...c, id: 'cat' + i, order: i })));
  else for (const d of DEFAULT_CATEGORIES) { // 新版加的關鍵字補進去（使用者自己加的不動）；還沒有的新分類才新增
    const c = db.all('categories').find(x => x.name === d.name);
    if (!c) { await db.add('categories', { ...d, id: 'cat-' + d.name, order: db.all('categories').length }); continue; }
    const add = c ? d.keywords.filter(k => !(c.keywords || []).includes(k)) : [];
    const patch = {};
    if (add.length) patch.keywords = [...(c.keywords || []), ...add];
    if (d.counts === false && c.counts !== false) patch.counts = false;
    if (d.bucket && c.bucket !== d.bucket) patch.bucket = d.bucket;
    if (Object.keys(patch).length) await db.update('categories', c.id, patch);
  }
  if (!db.all('shortcuts').length) await db.addMany('shortcuts', [
    { id: 'sc1', label: '加油 $500', input: '-500加油', order: 1 },
    { id: 'sc2', label: '便當 $100', input: '-100便當', order: 2 },
    { id: 'sc3', label: '幫手 $1500', input: '-$1500幫手', order: 3 },
  ]);
  if (!db.get('settings', 'main')) await db.add('settings', { id: 'main', codes: DEFAULT_CODES, defaultAccount: '現金', pdfPasswords: {} });
}

export const codes = () => db.settings().codes || DEFAULT_CODES;
export const categories = () => db.all('categories').sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
export const catOf = name => categories().find(c => c.name === name);
export const isCard = name => BANKS.includes(name);
export const LOAN_CATS = ['利息', '還本金', '轉帳－繳卡費', '借款入帳'];
const NO_COUNT_CATS = ['還本金', '轉帳－繳卡費', '借款入帳', '繳卡費'];
// 這筆算不算這個月的收入／花費：轉帳不算；分類標了 counts:false 也不算
export function countsInStats(t) {
  if (!t || t.type === 'transfer') return false;
  if (t.counts === false) return false;
  const c = catOf(t.category);
  if (c && c.counts === false) return false;
  if (NO_COUNT_CATS.includes(t.category)) return false;
  return t.type === 'income' || t.type === 'expense';
}
export const countsAsIncome = t => t?.type === 'income' && countsInStats(t);
export const countsAsExpense = t => t?.type === 'expense' && countsInStats(t);

// 標籤（照使用者 TimeTree 的設定）
export const DEFAULT_LABELS = [
  { id: 1, name: '工作行程', color: '#2ecc87' }, { id: 6, name: '工作支出', color: '#e73b3b' },
  { id: 2, name: '其他工作', color: '#3dc2c8' }, { id: 3, name: '工作時數', color: '#47b2f7' },
  { id: 9, name: '休假安排', color: '#fdc02d' }, { id: 7, name: '記帳', color: '#f35f8c' },
  { id: 4, name: '出遊', color: '#948078' }, { id: 5, name: '黑色', color: '#212121' },
  { id: 8, name: '珊瑚粉', color: '#fb7f77' }, { id: 10, name: '紫色', color: '#b38bdc' },
];
export const labels = () => db.settings().labels || DEFAULT_LABELS;
export const labelOf = id => labels().find(l => l.id === +id) || labels()[0];

// 對話框輸入時自動配的標籤：工作、工作支出、記帳、記事
export const AUTO_KINDS = [['job', '工作'], ['workTx', '工作支出（幫手、油錢…）'], ['tx', '記帳（個人收支）'], ['note', '記事（一般行程）']];
export const autoLabels = () => ({ job: 1, workTx: 6, tx: 7, note: 2, ...(db.settings().autoLabels || {}) });
export const eventLabel = e => e.label ?? (e.type === 'job' ? autoLabels().job : autoLabels().note);
export const txLabelId = t => t.label ?? (t.biz === '公' ? autoLabels().workTx : autoLabels().tx);

// 這筆行程有沒有落在這一天（含多天、重複）
const dayNum = d => Math.round(new Date(d + 'T00:00:00Z') / 864e5);
export function covers(e, date) {
  const start = e.date, end = e.endDate && e.endDate > e.date ? e.endDate : e.date;
  if (date < start) return false;
  if (!e.repeat) return date <= end;
  const span = dayNum(end) - dayNum(start), off = dayNum(date) - dayNum(start);
  if (e.repeatUntil && date > e.repeatUntil) return false;
  if (e.repeat === 'daily') return true;
  if (e.repeat === 'weekly') return off % 7 <= span;
  const [, sm, sd] = start.split('-').map(Number), [, m, d] = date.split('-').map(Number);
  if (e.repeat === 'monthly') return span ? off % 30 <= span && d >= sd && d <= sd + span : d === sd;
  if (e.repeat === 'yearly') return m === sm && d >= sd && d <= sd + span;
  return date <= end;
}
export const eventsOn = date => db.all('events').filter(e => covers(e, date)).sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
export const txsOn = date => db.all('transactions').filter(t => t.date === date).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
export const hasJob = date => db.all('events').some(e => e.date === date && e.type === 'job');

// 找出要被「$金額 …」標記完成的那筆未完成工作
function findOpenJob(ev) {
  const key = s => (s || '').replace(/\s+/g, '');
  const cands = db.all('events').filter(e => e.type === 'job' && !e.done &&
    (key(e.title) === key(ev.title) || (e.codeRaw === ev.codeRaw && e.client && e.client === ev.client)));
  if (!cands.length) return null;
  const dist = e => Math.abs(new Date(e.date) - new Date(ev.date));
  return cands.sort((a, b) => dist(a) - dist(b))[0];
}

// 每個支出分類算公帳還是私帳：'公' 一律公、'私' 一律私、'day' 當天有工作才算公
const DAY_BASED = ['加油', '停車', '過路費', '租車'];
export const bizModeOf = c => c?.bizMode || (c?.work ? (DAY_BASED.includes(c.name) ? 'day' : '公') : '私');
export function bizFor(tx, date) {
  if (tx.type !== 'expense') return tx.type === 'income' && tx.work ? '公' : (tx.type === 'income' ? '私' : '');
  const mode = bizModeOf(catOf(tx.category));
  return mode === 'day' ? (hasJob(date) ? '公' : '私') : mode;
}

// 改分類的公私設定，以前記的同分類全部一起改，回傳改了幾筆
// 平常手機裡只有最近 3 個月：要一起改以前的帳，先把那個分類的帳（和那幾天的行程）讀進來
async function loadCategory(name, withDays) {
  await db.ensureWhere('transactions', 'category', name);
  if (withDays) await loadDaysOf(db.all('transactions').filter(t => t.category === name));
}
async function loadDaysOf(list) {
  const dates = list.map(t => t.date).filter(Boolean).sort();
  if (dates.length) await db.ensureRange(dates[0], dates[dates.length - 1]);
}

export async function setCategoryBiz(id, mode) {
  const c = db.get('categories', id);
  await loadCategory(c.name, mode === 'day'); // 「當天有工作才算公」才要看以前的行程
  await db.update('categories', id, { bizMode: mode, work: mode !== '私' });
  let n = 0;
  for (const t of db.all('transactions').filter(t => t.type === 'expense' && t.category === c.name)) {
    const biz = bizFor(t, t.date);
    if (t.biz !== biz) { await db.update('transactions', t.id, { biz }); n++; }
  }
  return n;
}

// 分類改名：以前記的也跟著改名
export async function renameCategory(id, name) {
  const old = db.get('categories', id).name;
  await db.ensureWhere('transactions', 'category', old);
  await db.update('categories', id, { name });
  for (const t of db.all('transactions').filter(t => t.category === old)) await db.update('transactions', t.id, { category: name });
}

// 同一家店的消費：名稱包含關鍵字的全部改成同一個分類（公私也照新分類重算）
export const sameMerchant = (key, type = 'expense') => !key ? [] :
  db.all('transactions').filter(t => t.type === type && (t.note || '').toLowerCase().includes(key.toLowerCase()));
export async function recategorize(list, category) {
  await loadDaysOf(list); // 公私要看那天有沒有工作
  for (const t of list) await db.update('transactions', t.id, { category, biz: bizFor({ ...t, category }, t.date) });
}
// 記住「名稱包含 X → 分類 Y」，之後從 Gmail 抓到的自動套用
export const merchantRules = () => db.settings().merchantRules || {};
// 規則的值：舊的是分類名稱（字串），新的是 { category, biz }（連公私一起記）
export const ruleOf = note => {
  const n = (note || '').toLowerCase();
  const v = Object.entries(merchantRules()).find(([k]) => k && n.includes(k.toLowerCase()))?.[1];
  return !v ? null : typeof v === 'string' ? { category: v } : v;
};
export const ruleFor = note => ruleOf(note)?.category;
export const ruleText = v => typeof v === 'string' ? v : `${v.category}${v.biz ? '・' + (v.biz === '公' ? '公帳' : '私帳') : ''}`;
// 一次改好幾筆：分類、公私（biz 沒給就照分類的設定算）
export async function bulkEdit(list, { category, biz }) {
  await loadDaysOf(list);
  for (const t of list) {
    const cat = category || t.category;
    await db.update('transactions', t.id, { category: cat, biz: biz || bizFor({ ...t, category: cat }, t.date) });
  }
}
// 分類分「工作」「個人」兩組，常用的排前面（看手機裡最近的帳用了幾次）
export function categoryGroups(kind) {
  const k = kind === 'income' ? 'income' : 'expense';
  const used = {};
  for (const t of db.all('transactions')) if (t.type === k) used[t.category] = (used[t.category] || 0) + 1;
  const list = categories().filter(c => (c.kind || 'expense') === k)
    .sort((a, b) => (used[b.name] || 0) - (used[a.name] || 0) || (a.order ?? 0) - (b.order ?? 0));
  const isWork = c => k === 'income' ? !!c.work : bizModeOf(c) !== '私';
  const loan = categories().filter(c => c.bucket === 'loan' || LOAN_CATS.includes(c.name));
  return { work: list.filter(c => !loan.includes(c) && isWork(c)), personal: list.filter(c => !loan.includes(c) && !isWork(c)), loan };
}

// 不是代號寫法的行程（例如「紙箱20 英湖」）：名稱一模一樣、還沒記金額的，就是同一筆
function findSameTitle(note, date) {
  const key = s => (s || '').replace(/\s+/g, ''), k = key(note);
  if (!k) return null;
  return db.all('events').filter(e => !e.done && !e.repeat && key(e.title) === k)
    .sort((a, b) => Math.abs(new Date(a.date) - new Date(date)) - Math.abs(new Date(b.date) - new Date(date)))[0] || null;
}
// 行程的錢算哪一類：工作（代號寫法、「工作」標籤、有填客源）→ 搬家・公帳；其他照關鍵字猜
export const isWorkEvent = e => e.type === 'job' || !!e.lead || +eventLabel(e) === +autoLabels().job;

// 收入的名稱是工作代號寫法（038.逢甲3.0 艾克 賴.粉）卻沒有行程 → 找到行程連起來，沒有就補一筆；回傳行程 id
export async function linkJobIncome(txId) {
  const t = db.get('transactions', txId);
  if (!t || t.type !== 'income' || t.category === '二手家具賣出' || (t.eventId && db.get('events', t.eventId))) return '';
  const head = `$${t.amount} `, title = head + (t.note || '').replace(/^\s*\$[\d,]+\s*/, '').split('\n')[0];
  const p = parseLine(title, { now: new Date(t.date + 'T00:00:00') });
  if (p?.event?.type !== 'job') return '';
  const open = findOpenJob({ ...p.event, date: t.date });
  const near = open && Math.abs(new Date(open.date) - new Date(t.date)) <= 3 * 864e5 ? open : null;
  const lead = near?.lead || leadFromTitle(title);
  const e = near
    ? await db.update('events', near.id, { done: true, amount: t.amount, title: /^\s*\$/.test(near.title || '') ? near.title : head + near.title, lead })
    : await db.add('events', { ...p.event, title, date: t.date, endDate: '', time: t.time || '', endTime: '', allDay: !t.time, repeat: '', label: autoLabels().job, lead, note: '', done: true, amount: t.amount, source: '手動' });
  const eventId = near ? near.id : e.id;
  await db.update('transactions', txId, { eventId, category: t.category === '其他收入' ? '搬家' : t.category, work: true, biz: '公', date: near ? near.date : t.date });
  return eventId;
}

/** 把確認卡片上的解析結果寫入資料庫，回傳寫了哪些東西 */
export async function saveParsed(p, source = '手動') {
  const saved = [];
  let eventId = null;
  if (!p.event && p.txs.length === 1 && p.txs[0].type === 'income' && source !== 'TimeTree') {
    const t = p.txs[0], open = findSameTitle(t.note, t.date || p.date);
    if (open) {
      await db.update('events', open.id, { done: true, amount: t.amount, doneRaw: p.raw, title: `$${t.amount} ${open.title}` });
      eventId = open.id; t.date = open.date; t.eventId = open.id;
      if (isWorkEvent(open) && t.category === '其他收入') Object.assign(t, { category: '搬家', work: true });
      saved.push({ col: 'events', id: open.id, matched: true });
    }
  }
  // 不是工作、有金額（-$1000 幫手、+$2000 紅包）：今天和以前的只記收支，不放行程（未來的照放，官網才會擋時段）
  const moneyOnly = p.event && p.event.type !== 'job' && p.txs.length && source !== 'TimeTree' && !p.event.repeat
    && (p.event.date || p.date || ymd(new Date())) <= ymd(new Date());
  if (p.event && !moneyOnly) {
    const ev = { ...p.event, raw: p.raw, source };
    if (!ev.lead) { const ld = leadFromTitle(ev.title || p.raw); if (ld) ev.lead = ld; }
    if (ev.label == null) {
      const a = autoLabels(), workCost = p.txs.some(t => t.type === 'expense' && catOf(t.category)?.work);
      ev.label = ev.type === 'job' ? a.job : workCost ? a.workTx : p.txs.length ? a.tx : a.note;
    }
    const open = ev.type === 'job' && ev.done ? findOpenJob(ev) : null;
    if (open) {
      // 跟 TimeTree 習慣一樣：完成後標題最前面寫上實收金額
      const title = /^\s*(\$|\d+[-_]\d+\s)/.test(open.title || '') ? open.title : `$${ev.amount} ${open.title || ''}`.trim();
      await db.update('events', open.id, { done: true, amount: ev.amount, doneRaw: p.raw, title });
      eventId = open.id; saved.push({ col: 'events', id: open.id, matched: true });
      p.txs.forEach(t => { if (t.matchJob) t.date = open.date; });
    } else {
      // 「1105、06、09~12」這種好幾天的行程：
      // 一般行程 → 連在一起的日子併成「一筆多天行程」（月曆一條長條，改一次全部跟著改）；1105~06 一筆、1109~12 一筆
      // 工作、有金額的 → 還是每天一筆（錢和完成要分開算）
      const dates = p.dates && p.dates.length > 1 ? [...p.dates].sort() : null;
      const joinable = dates && ev.type !== 'job' && !p.txs.length && !ev.repeat;
      if (joinable) {
        const runs = [];
        for (const d of dates) { const r = runs[runs.length - 1]; if (r && addDay(r[1]) === d) r[1] = d; else runs.push([d, d]); }
        for (const [i, [a, b]] of runs.entries()) {
          const r = await db.add('events', { ...ev, date: a, endDate: b > a ? b : '', done: false, amount: 0 });
          if (!i) eventId = r.id; saved.push({ col: 'events', id: r.id });
        }
      } else {
        const r = await db.add('events', ev); eventId = r.id; saved.push({ col: 'events', id: r.id });
        for (const d of (p.dates || []).slice(1)) {
          const extra = await db.add('events', { ...ev, date: d, done: false, amount: 0 }); saved.push({ col: 'events', id: extra.id });
        }
      }
    }
  }
  for (const t of p.txs) {
    const date = t.date || p.date;
    const tx = { ...t, date, time: t.time || p.time || '', source, raw: p.raw };
    delete tx.matchJob;
    if (eventId && ((p.event?.type === 'job' && t.type === 'income') || source === 'TimeTree')) tx.eventId = eventId;
    if (tx.type !== 'transfer' && !tx.biz) tx.biz = bizFor(tx, date);
    if (!tx.account && tx.type !== 'transfer') tx.account = db.settings().defaultAccount || '現金';
    const r = await db.add('transactions', tx); saved.push({ col: 'transactions', id: r.id });
  }
  return saved;
}

// ---- 統計 ----
const sum = (list, f = x => x.amount) => list.reduce((s, x) => s + (+f(x) || 0), 0);
export const monthOf = d => d.slice(0, 7);

export function dayInfo(date) {
  const txs = txsOn(date);
  const workIncome = sum(txs.filter(t => countsAsIncome(t) && t.biz === '公'));
  const workCost = sum(txs.filter(t => countsAsExpense(t) && t.biz === '公'));
  return { events: eventsOn(date), txs, workIncome, workCost, net: workIncome - workCost };
}

export function monthStats(ym) {
  const txs = db.all('transactions').filter(t => monthOf(t.date) === ym);
  const jobs = db.all('events').filter(e => e.type === 'job' && monthOf(e.date) === ym);
  const inc = txs.filter(countsAsIncome), exp = txs.filter(countsAsExpense);
  const workInc = inc.filter(t => t.biz === '公'), workExp = exp.filter(t => t.biz === '公'), persExp = exp.filter(t => t.biz !== '公');
  const groupBy = (list, key) => list.reduce((m, x) => (m[key(x)] = (m[key(x)] || 0) + (+x.amount || 0), m), {});

  const service = {};
  // 老闆 11/28 規則：3＝全部我搬（基本款）；3 再加 6／8／9（長途、打包、復位）時，3 不另外算，只記後面那些特別服務
  // 例：03→全部我搬；036→長途；038→打包；0389→打包＋復位；0368→長途＋打包
  const svcOf = j => { const a = [...new Set(j.services || [])]; return a.includes('3') && ['6', '8', '9'].some(x => a.includes(x)) ? a.filter(x => x !== '3') : a; };
  for (const j of jobs) for (const s of svcOf(j)) {
    const o = service[s] = service[s] || { count: 0, done: 0, total: 0 };
    o.count++; if (j.done) { o.done++; o.total += +j.amount || 0; }
  }
  const t35 = jobs.filter(j => j.truck === '3.5').length;
  return {
    ym, workIncome: sum(workInc), workCost: sum(workExp), workNet: sum(workInc) - sum(workExp),
    workCostBy: groupBy(workExp, t => t.category), helper: sum(workExp.filter(t => t.category === '幫手')),
    jobs: jobs.length, jobsDone: jobs.filter(j => j.done).length, openJobs: jobs.filter(j => !j.done && j.date < ymd(new Date())),
    service, truck: { '3.5': t35, '2.7': jobs.length - t35 },
    personal: sum(persExp), personalBy: groupBy(persExp, t => t.category),
    byAccount: groupBy(exp, t => t.account || '現金'),
    totalIncome: sum(inc), totalExpense: sum(exp), flow: sum(inc) - sum(exp),
  };
}

const ymStep = (ym, n) => { const [y, m] = ym.split('-').map(Number); return ymd(new Date(y, m - 1 + n, 1)).slice(0, 7); };
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return ymd(x); };
// 帳單沒存起迄日時：用這期匯入明細的最早／最晚一天；上一期有明細就從它隔天起算（例：11/20–12/19）
function statementPeriod(bank, st, prevSt) {
  const datesOf = s => !s?.msgId ? [] : db.all('transactions')
    .filter(t => t.account === bank && String(t.externalId || '').startsWith(s.msgId + '#') && t.type !== 'transfer')
    .map(t => t.date).filter(Boolean).sort();
  const dates = datesOf(st);
  if (!dates.length) return null;
  const to = dates[dates.length - 1], prevDates = datesOf(prevSt);
  if (prevDates.length) return { from: addDays(prevDates[prevDates.length - 1], 1), to };
  const x = new Date(to + 'T00:00:00'); x.setMonth(x.getMonth() - 1); x.setDate(x.getDate() + 1);
  return { from: ymd(x), to };
}

// 本月要繳的卡費 = 上個月各卡消費（扣掉退款）。對話框提醒仍用「這個月截止」
export function cardBills(ym) {
  const [y, m] = ym.split('-').map(Number);
  const prev = ymd(new Date(y, m - 2, 1)).slice(0, 7);
  const txs = db.all('transactions').filter(t => monthOf(t.date) === prev && isCard(t.account));
  const bills = Object.fromEntries(BANKS.map(b => [b, 0]));
  for (const t of txs) bills[t.account] += t.type === 'expense' ? +t.amount : t.type === 'income' ? -t.amount : 0;
  // 有抓到帳單的，直接用帳單上的「本期應繳」（截止日在這個月的那一期）
  const cs = db.settings().cardStatements || {}, dueDate = {}, estimated = {}, period = {};
  for (const b of BANKS) {
    const list = cs[b] || [];
    const st = list.filter(s => (s.dueDate || '').slice(0, 7) === ym);
    if (st.length) {
      bills[b] = sum(st); dueDate[b] = st.map(s => s.dueDate).sort().pop();
      const pick = arr => arr.slice().sort((a, c) => (a.dueDate || '').localeCompare(c.dueDate || '')).pop();
      const p = statementPeriod(b, pick(st), pick(list.filter(s => (s.dueDate || '').slice(0, 7) === prev)));
      if (p) period[b] = p;
    } else estimated[b] = bills[b] > 0;
  }
  const paid = db.all('transactions').filter(t => t.type === 'transfer' && monthOf(t.date) === ym);
  const paidBy = Object.fromEntries(BANKS.map(b => [b, sum(paid.filter(t => t.to === b))]));
  return { prev, bills, total: sum(Object.values(bills), x => x), paidBy, dueDate, estimated, period };
}

// 統計頁看 ym 月：這個月刷的卡，對「截止日在下個月」的那一期帳單（各銀行結帳日不同，不看曆月）
export function cardBillsForView(ym) {
  return { ...cardBills(ymStep(ym, 1)), spendYm: ym };
}

export function recent(n = 40) {
  const list = [
    ...db.all('events').map(e => ({ col: 'events', rec: e })),
    ...db.all('transactions').filter(t => !t.eventId).map(t => ({ col: 'transactions', rec: t })),
  ];
  return list.sort((a, b) => (b.rec.createdAt || '').localeCompare(a.rec.createdAt || '')).slice(0, n).reverse();
}

// 去重：同帳戶、同金額、日期差 2 天內（年份差一年、月日相同也算，避免 12 月通知被記成隔年）
export const cardSourced = t => t.source === 'Gmail' || t.source === '匯入檔';
export const weakSourced = t => t.source === '手動' || t.source === '雲端發票';
export function nearDate(a, b) {
  if (!a || !b) return false;
  if (Math.abs(new Date(a) - new Date(b)) <= 2 * 864e5) return true;
  return a.slice(5) === b.slice(5) && Math.abs(+a.slice(0, 4) - +b.slice(0, 4)) === 1;
}
export function weakerMatches(tx, list, skip = new Set()) {
  if (!cardSourced(tx)) return [];
  return list.filter(t => !skip.has(t.id) && weakSourced(t) && +t.amount === +tx.amount && t.type === tx.type && nearDate(t.date, tx.date) &&
    (t.account === tx.account || t.account === '現金' || t.source === '雲端發票'));
}
export function findDuplicate(tx, skip = new Set(), list = db.all('transactions')) {
  const rows = list.filter(t => !skip.has(t.id));
  if (tx.externalId && rows.some(t => t.externalId === tx.externalId)) return true;
  return rows.some(t => {
    if (+t.amount !== +tx.amount || t.type !== tx.type || !nearDate(t.date, tx.date)) return false;
    // 匯入刷卡時，手動現金／雲端發票讓路，留下卡片這筆
    if (cardSourced(tx) && weakSourced(t)) return false;
    return t.account === tx.account;
  });
}

// 完成一趟工作：改成已完成、標題前面寫實收、收入只留一筆（再按一次完成不會重複記）
const isPayrollTx = t => t && (t.source === '薪資' || String(t.payrollKey || '').startsWith('薪資|') || String(t.id || '').startsWith('pay-'));
const jobIncomeTxs = id => db.all('transactions').filter(t => t.eventId === id && t.type === 'income');
// 完成時自動記的那筆：連著這趟、分類是搬家。自己另外記的收入（沒連這趟、或分類不是搬家）不動
export const autoJobIncome = (job, t) => t && t.type === 'income' && t.eventId === job.id && t.category === '搬家';
export const payrollPostedForJob = job => {
  const month = String(job?.date || '').slice(0, 7);
  if (!month) return false;
  return db.all('transactions').some(t => isPayrollTx(t) && (
    String(t.payrollKey || '').includes(`|${month}|`) || String(t.id || '').startsWith(`pay-${month}-`) || String(t.date || '').slice(0, 7) === month
  ));
};
export function undoDonePrompt(job) {
  let msg = '確定要取消完成嗎？這趟會改回還沒做，完成時自動記的那筆收入會拿掉。自己另外記的帳不會動。';
  if (payrollPostedForJob(job)) msg += '\n這個月的薪水已經記入帳本。取消完成不會刪那筆薪水，請之後到薪資表核對。';
  return msg;
}
export async function completeJob(id, amount, { account = '現金', source = '手動', payWay } = {}) {
  const j = db.get('events', id);
  if (!j || j.type !== 'job') return null;
  const amt = Math.round(+amount || 0);
  if (!(amt > 0)) return null;
  const title = /^\s*\$/.test(j.title || '') ? j.title : `$${amt} ${j.title || ''}`.trim();
  const patch = { done: true, amount: amt, title };
  if (payWay) patch.payWay = payWay;
  await db.update('events', id, patch);
  const job = db.get('events', id);
  const auto = jobIncomeTxs(id).find(t => autoJobIncome(job, t));
  if (auto) await db.update('transactions', auto.id, { amount: amt, date: job.date, time: job.time || '', note: auto.note || j.title });
  else await db.add('transactions', { type: 'income', amount: amt, category: '搬家', work: true, biz: '公', account, date: job.date, time: job.time || '', note: j.title, eventId: id, source });
  return db.get('events', id);
}
export async function undoJobDone(id) {
  const j = db.get('events', id);
  if (!j || !j.done) return { ok: false, reason: 'not-done' };
  const removed = [];
  for (const t of jobIncomeTxs(id).filter(t => autoJobIncome(j, t))) {
    await db.remove('transactions', t.id);
    removed.push(t.id);
  }
  const title = String(j.title || '').replace(/^\s*\$[\d,]+\s+/, '');
  await db.update('events', id, { done: false, amount: 0, title, doneRaw: '' });
  return { ok: true, removed, payrollWarned: payrollPostedForJob(j) };
}

// 客源選項（可在設定裡自己改名稱）
export const DEFAULT_LEADS = ['回頭客', '粉專', 'Google 地圖', 'Google 廣告', '社團', '朋友介紹', 'AI 推薦', '其他'];
// 標題最後的來源字（地／回／粉）→ 客源。賴＝LINE 是回覆管道，不是客源，所以不填。
export const DEFAULT_LEAD_MAP = { '地': 'Google 地圖', '回': '回頭客', '粉': '粉專' };
// 老闆常打的簡寫（賴.朋、賴.介、賴.廠、賴.回頭）：客源清單裡有那一項才帶入
export const LEAD_ALIAS = { '朋': '朋友介紹', '介': '朋友介紹', '友': '朋友介紹', '廠': '廠商', '回頭': '回頭客' };
export const leadFromTitle = t => { const w = String(t || '').trim().split(/\s+/); const last = w[w.length - 1] || ''; const k = last.includes('.') ? last.slice(last.lastIndexOf('.') + 1) : (w.length > 1 ? last : ''); const m = db.settings().leadMap || DEFAULT_LEAD_MAP; return (k && (m[k] || leads().find(x => x.replace(/\s+/g, '') === k) || leads().find(x => x === LEAD_ALIAS[k]) || '')) || ''; };
export const leads = () => db.settings().leads || DEFAULT_LEADS;
export const leadOptions = cur => { const ls = leads(); const all = cur && !ls.includes(cur) ? [...ls, cur] : ls; return `<option value="">（未填）</option>${all.map(x => `<option ${x === cur ? 'selected' : ''}>${x.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</option>`).join('')}`; };

// ---- 借款 ----
// 利率存「百分之幾」：2.5 代表 2.5%。0 或空白＝無息。
export const ratePct = loan => Math.max(0, +loan?.rate || 0);
export const loanRemaining = loan => Math.max(0, Math.round(loan?.remaining != null && loan.remaining !== '' ? +loan.remaining : +loan?.original || 0));
export const loansAll = () => db.all('loans');
// 老闆要先還高利率：利率高的排前面，利率一樣再看還剩多少
export const sortLoansByRate = (list = loansAll()) => list.slice().sort((a, b) => ratePct(b) - ratePct(a) || loanRemaining(b) - loanRemaining(a) || String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'));

// 利息＝還剩 × 年利率 ÷ 12；剩下是本金。無息全部算本金。利息不會超過這次還的金額。
export function splitRepayment(remaining, rate, amount) {
  const amt = Math.max(0, Math.round(+amount || 0));
  const rem = Math.max(0, +remaining || 0);
  const pct = Math.max(0, +rate || 0);
  if (!amt) return { interest: 0, principal: 0 };
  if (!pct) return { interest: 0, principal: amt };
  const interest = Math.min(amt, Math.round(rem * (pct / 100) / 12));
  return { interest, principal: amt - interest };
}

export function payoffMonths(loan) {
  const rem = loanRemaining(loan), pay = Math.max(0, +loan?.payment || 0);
  if (rem <= 0) return 0;
  if (!pay) return Infinity;
  const pct = ratePct(loan);
  if (!pct) return Math.ceil(rem / pay);
  const r = (pct / 100) / 12;
  if (pay <= rem * r) return Infinity;
  return Math.ceil(-Math.log(1 - r * rem / pay) / Math.log(1 + r));
}
export function payoffMonth(loan, fromYm) {
  const n = payoffMonths(loan);
  if (!n) return '';
  if (!isFinite(n) || n > 600) return '';
  const start = loanPaidInMonth(loan, fromYm) ? ymStep(fromYm, 1) : fromYm;
  return ymStep(start, n - 1);
}
export const repayTxs = loanId => db.all('transactions').filter(t => t.loanId === loanId && t.repayRole);
export const loanPaidInMonth = (loan, ym) => repayTxs(loan.id).some(t => monthOf(t.date) === ym);
export const monthPrincipal = ym => sum(db.all('transactions').filter(t => t.repayRole === 'principal' && monthOf(t.date) === ym));
export const monthInterest = ym => sum(db.all('transactions').filter(t => (t.repayRole === 'interest' || t.category === '利息') && monthOf(t.date) === ym && countsAsExpense(t)));

export async function saveLoan(data, id) {
  const rec = {
    name: String(data.name || '').trim(),
    lenderKind: data.lenderKind === '家人' ? '家人' : '銀行',
    original: Math.max(0, Math.round(+data.original || 0)),
    remaining: Math.max(0, Math.round(data.remaining != null && data.remaining !== '' ? +data.remaining : +data.original || 0)),
    rate: Math.max(0, +data.rate || 0),
    payDay: Math.min(28, Math.max(1, Math.round(+data.payDay || 1))),
    payment: Math.max(0, Math.round(+data.payment || 0)),
    note: String(data.note || '').trim(),
  };
  if (!rec.name) throw new Error('請填借款名稱');
  if (!rec.original) throw new Error('請填原本借多少');
  return id ? db.update('loans', id, rec) : db.add('loans', rec);
}

async function restoreRepay(tx) {
  if (!tx?.loanId || tx.repayRole !== 'principal') return;
  const loan = db.get('loans', tx.loanId); if (!loan) return;
  await db.update('loans', loan.id, { remaining: loanRemaining(loan) + Math.round(+tx.amount || 0) });
}

// 刪一筆還款相關的帳：利息＋本金一起拿掉，本金加回還剩
export async function removeTransaction(id) {
  const t = db.get('transactions', id); if (!t) return;
  const group = t.repayId ? db.all('transactions').filter(x => x.repayId === t.repayId) : [t];
  for (const x of group) {
    await restoreRepay(x);
    await db.remove('transactions', x.id);
  }
}

export async function saveRepayment({ loanId, amount, date, time, account, note, repayId }) {
  const loan = db.get('loans', loanId);
  if (!loan) throw new Error('請選一筆借款');
  const amt = Math.round(+amount || 0);
  if (!(amt > 0)) throw new Error('請輸入金額');
  let remaining = loanRemaining(loan);
  const old = repayId ? db.all('transactions').filter(t => t.repayId === repayId) : [];
  for (const t of old) if (t.repayRole === 'principal') remaining += Math.round(+t.amount || 0);
  const split = splitRepayment(remaining, loan.rate, amt);
  const rid = repayId || ('rp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  const acc = account || db.settings().defaultAccount || '現金';
  const title = (note || '').trim() || `${loan.name} ${+String(date).slice(5, 7)} 月還款`;
  const base = { date, time: time || '', account: acc, loanId, repayId: rid, source: '手動', biz: '私' };
  for (const t of old) await db.remove('transactions', t.id);
  if (split.interest) await db.add('transactions', { ...base, type: 'expense', amount: split.interest, category: '利息', counts: true, repayRole: 'interest', note: `${loan.name} 利息`, memo: title });
  if (split.principal) await db.add('transactions', { ...base, type: 'expense', amount: split.principal, category: '還本金', counts: false, repayRole: 'principal', note: `${loan.name} 還本金`, memo: title });
  await db.update('loans', loan.id, { remaining: Math.max(0, remaining - split.principal) });
  return { ...split, repayId: rid, remaining: Math.max(0, remaining - split.principal) };
}

// ---- 月初固定支出 ----
export const fixedBillsAll = () => db.all('fixedBills').slice().sort((a, b) => (+a.day || 1) - (+b.day || 1) || String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'));
export async function saveFixedBill(data, id) {
  const rec = {
    name: String(data.name || '').trim(),
    amount: Math.max(0, Math.round(+data.amount || 0)),
    day: Math.min(28, Math.max(1, Math.round(+data.day || 1))),
    countsAsExpense: data.countsAsExpense !== false && data.countsAsExpense !== 'false',
    kind: data.kind || 'custom',
    paid: data.paid || {},
  };
  if (!rec.name) throw new Error('請填名稱');
  return id ? db.update('fixedBills', id, rec) : db.add('fixedBills', rec);
}
export async function toggleFixedPaid(id, ym) {
  const b = db.get('fixedBills', id); if (!b) return;
  const paid = { ...(b.paid || {}) };
  paid[ym] = !paid[ym];
  await db.update('fixedBills', id, { paid });
}

// 這個月要付的固定項目：自己加的、每筆借款、這個月要繳的卡費
export function monthFixedItems(ym) {
  const items = [];
  for (const b of fixedBillsAll()) {
    items.push({
      id: b.id, src: 'custom', name: b.name, amount: +b.amount || 0, day: +b.day || 1,
      countsAsExpense: b.countsAsExpense !== false, paid: !!b.paid?.[ym],
      tag: b.countsAsExpense !== false ? '支出' : '轉帳（不算支出）',
    });
  }
  for (const loan of sortLoansByRate()) {
    const paid = loanPaidInMonth(loan, ym);
    const split = splitRepayment(loanRemaining(loan) + (paid ? monthPrincipalOf(loan, ym) : 0), loan.rate, loan.payment);
    items.push({
      id: loan.id, src: 'loan', name: loan.name, amount: +loan.payment || 0, day: +loan.payDay || 1,
      countsAsExpense: split.interest > 0, paid,
      tag: ratePct(loan) ? '本金＋利息' : '全部本金',
    });
  }
  const bills = cardBills(ym);
  if (bills.total > 0) {
    const paidAmt = sum(Object.values(bills.paidBy || {}), x => x);
    const due = Object.values(bills.dueDate || {}).filter(Boolean).sort()[0];
    items.push({
      id: 'cards', src: 'card', name: '卡費', amount: bills.total, day: due ? +due.slice(8) : 1,
      countsAsExpense: false, paid: paidAmt >= bills.total && bills.total > 0,
      tag: '轉帳（不算支出）',
    });
  }
  return items.sort((a, b) => a.day - b.day || String(a.name).localeCompare(String(b.name), 'zh-Hant'));
}
const monthPrincipalOf = (loan, ym) => sum(repayTxs(loan.id).filter(t => t.repayRole === 'principal' && monthOf(t.date) === ym));

export function unpaidBills(ym, todayStr = ymd(new Date())) {
  const day = +String(todayStr).slice(8);
  return monthFixedItems(ym).filter(x => !x.paid).map(x => ({ ...x, overdue: ym < todayStr.slice(0, 7) || (ym === todayStr.slice(0, 7) && day > x.day) }));
}

// 營業額目標預設：去年同月 × 1.05，和近 3 個月平均，取比較大的
export function defaultRevenueGoal(ym, incomeOf) {
  const lastYear = (+incomeOf(ymStep(ym, -12)) || 0) * 1.05;
  const last3 = [1, 2, 3].map(n => +incomeOf(ymStep(ym, -n)) || 0);
  const avg = (last3[0] + last3[1] + last3[2]) / 3;
  return Math.round(Math.max(lastYear, avg));
}
export function monthGoals(ym) {
  const g = db.settings().goals || {};
  const incomeOf = m => monthStats(m).workIncome;
  const autoGoal = defaultRevenueGoal(ym, incomeOf);
  const revenueGoal = g.revenue?.[ym] != null && g.revenue[ym] !== '' ? Math.round(+g.revenue[ym] || 0) : autoGoal;
  const s = monthStats(ym);
  const jobs = s.jobs, earned = s.workIncome;
  const remain = Math.max(0, revenueGoal - earned);
  const doneJobs = db.all('events').filter(e => e.type === 'job' && e.done && monthOf(e.date) === ym);
  const avgJob = doneJobs.length ? earned / doneJobs.length : (() => {
    const prev = [1, 2, 3].map(n => {
      const m = ymStep(ym, -n), st = monthStats(m);
      return st.jobsDone ? st.workIncome / st.jobsDone : 0;
    }).filter(Boolean);
    return prev.length ? prev.reduce((a, b) => a + b, 0) / prev.length : 0;
  })();
  const moreJobs = avgJob > 0 ? Math.ceil(remain / avgJob) : 0;
  const emergencyTarget = g.emergencyTarget != null && g.emergencyTarget !== '' ? Math.round(+g.emergencyTarget || 0) : 300000;
  const emergencyCurrent = Math.max(0, Math.round(+g.emergencyCurrent || 0));
  const emergencyPct = emergencyTarget ? Math.min(100, Math.round(emergencyCurrent / emergencyTarget * 100)) : 0;
  const repay = monthPrincipal(ym) + monthInterest(ym);
  const investable = s.totalIncome - s.totalExpense - monthPrincipal(ym);
  const saveRate = s.totalIncome ? investable / s.totalIncome : 0;
  return {
    ym, autoGoal, revenueGoal, jobs, earned, remain, moreJobs, avgJob,
    emergencyTarget, emergencyCurrent, emergencyPct, emergencyLeft: Math.max(0, emergencyTarget - emergencyCurrent),
    income: s.totalIncome, expense: s.totalExpense, repay, principal: monthPrincipal(ym), investable, saveRate,
    unpaid: unpaidBills(ym),
  };
}
export async function saveGoals(patch) {
  const goals = { emergencyTarget: 300000, emergencyCurrent: 0, revenue: {}, ...(db.settings().goals || {}), ...patch };
  if (patch.revenueMonth) {
    goals.revenue = { ...(db.settings().goals?.revenue || {}), [patch.revenueMonth]: patch.revenueValue };
    delete goals.revenueMonth; delete goals.revenueValue;
  }
  await db.saveSettings({ goals });
}
