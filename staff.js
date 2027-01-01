// 員工：設定員工、工作派工、算薪水，並把「員工看得到的內容」寫到員工頁（staff.html）。
// 員工頁只讀得到 staffBoards/{代碼} 這一份，看不到你的帳、其他行程和其他人的薪水。
// 抽成：業績 = 收款 − 外縣市油資 − 其他成本 − 時薪 PT 工資；每人 = 業績 ÷ 抽成人數（你去也算一人）× 抽成 %
import * as db from './store.js';
import * as L from './ledger.js';
import { ymd } from './parser.js';
import {
  usesNewPay, hoursOfCrew, payDay, payMonthJobs, monthCards, helperRatio,
  planPayrollPosts, manualHelperTxs, JUNK_PARTS, WASTE_PARTS, NEW_PAY_FROM,
} from './pay.js';

let C; // openModal, closeModal, toast, render, openEvent, modalHead
export const initStaff = ctx => { C = ctx; injectPayCss(); };
function injectPayCss() {
  if (document.getElementById('pay-css')) return;
  const s = document.createElement('style'); s.id = 'pay-css';
  s.textContent = `.pay-person{border:1px solid var(--line);border-radius:12px;padding:8px 10px;margin:8px 0;background:#fff}
.pay-as{display:flex;gap:8px;margin:8px 0}.pay-as button{flex:1;padding:10px}.pay-as button.on{background:var(--navy);color:#fff}
.pay-both{display:flex;gap:8px;margin:8px 0}.pay-both span{flex:1;background:#f4f6fa;border-radius:10px;padding:8px;text-align:center;font-weight:700}
.pay-slip{background:#fff;border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:8px 0}
.pay-slip>b{font-size:17px}.pay-slip>span{float:right;color:var(--muted)}
.pay-slip div{display:flex;justify-content:space-between;padding:2px 0}.pay-slip .sum{border-top:1px solid var(--line);margin-top:4px;padding-top:6px;font-weight:700}
.pay-card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:10px 12px;margin:10px 0}
.pay-card h4{display:flex;justify-content:space-between;margin:0 0 8px}.pay-card h4 span{color:var(--green)}
.pay-cols{display:grid;grid-template-columns:1fr 1fr;gap:6px}.pay-cols div{background:#f4f6fa;border-radius:10px;padding:8px}
.pay-cols b{display:block;font-size:18px}
.pay-job{display:block;width:100%;text-align:left;margin-top:6px}`;
  document.head.appendChild(s);
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => (n < 0 ? '-$' : '$') + Math.abs(Math.round(+n || 0)).toLocaleString('zh-TW');
const today = () => ymd(new Date());
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return ymd(x); };
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const md = d => { const x = new Date(d + 'T00:00:00'); return `${x.getMonth() + 1}/${x.getDate()}（${WEEK[x.getDay()]}）`; };

export const ROLES = { temp: '臨時 PT（時薪）', pt: '固定 PT（抽成）', emp: '固定員工（抽成＋獎金）' };
const DEFAULT_RULES = { kmRate: 7, tempHours: 3, photoRequired: false, tiers: [{ name: '師傅', pct: 50 }, { name: '半師', pct: 45 }, { name: '菜鳥', pct: 35 }] };
export const rules = () => ({ ...DEFAULT_RULES, ...(db.settings().payRules || {}) });
// 老闆自己也是員工名單裡的一個人，跟大家一樣派工、打卡、算薪水（不特別標示）
export const staffList = () => db.settings().staff || [];
export const staffById = id => staffList().find(s => s.id === id);
// 還沒派人：還沒做、今天以後、沒派任何人
export const unassigned = e => e.type === 'job' && !e.done && e.date >= today() && !(e.crew || []).some(c => staffById(c.sid));
const tierPct = name => rules().tiers.find(t => t.name === name)?.pct ?? 0;
const newToken = () => [...crypto.getRandomValues(new Uint8Array(15))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 24);
const isCom = st => st && st.role !== 'temp';

// 員工頁網址：正式版放在官網那邊（跟報價單頁一樣），手機點連結才不會被老闆 App 搶走；本機測試模式用同一層 + &local
const STAFF_PAGE = 'https://kk3414966-cmd.github.io/business-sites/moving/staff.html';
export const linkOf = st => {
  if (db.getMode() === 'local') return `${location.origin + location.pathname.replace(/[^/]*$/, '')}staff.html?t=${st.token}&local`;
  return `${STAFF_PAGE}?t=${st.token}`;
};

// ---- 時數：自己填的 > 員工按的開始／結束 > 預設 3 小時 ----
const ackOf = (st, eid) => db.boardGet(st?.token)?.acks?.[eid] || {};
function hoursOf(e, c) {
  if (usesNewPay(e.date)) return hoursOfCrew(c, ackOf(staffById(c.sid), e.id));
  if (+c.hours > 0) return +c.hours;
  const a = ackOf(staffById(c.sid), e.id);
  if (a.start && a.end) { const h = (new Date(a.end) - new Date(a.start)) / 36e5; if (h > 0) return Math.round(h * 2) / 2; }
  return rules().tempHours;
}
const payAsOf = (c, st) => c?.payAs || (isCom(st) ? 'com' : 'hour');
const staffPct = st => st?.pct ?? tierPct(st?.tier);
function dayJobsOf(e) {
  const list = db.all('events').filter(x => x.type === 'job' && x.date === e.date);
  return list.some(x => x.id === e.id) ? list.map(x => x.id === e.id ? e : x) : [...list, e];
}
function payCtx(trial = {}) {
  return { staffById, ackOf: (sid, eid) => ackOf(staffById(sid), eid), trial };
}

// ---- 一趟工作的薪水 ----
// ov＝試算用的暫時數字（不存）：amount 收款、pct {員工: %}、hours {員工: 時數}；有填收款就算，沒完成也能試算
const has = v => v !== undefined && v !== null && v !== '';
export function jobPay(e, ov = {}) {
  if (usesNewPay(e.date)) return jobPayNew(e, ov);
  return jobPayOld(e, ov);
}
function jobPayNew(e, ov = {}) {
  const trial = { amount: {}, hours: {}, pct: {}, bonus: {} };
  if (has(ov.amount)) trial.amount[e.id] = +ov.amount;
  if (ov.hours) trial.hours[e.id] = ov.hours;
  if (ov.pct) trial.pct[e.id] = ov.pct;
  if (ov.bonus) trial.bonus[e.id] = ov.bonus;
  const P = payDay(dayJobsOf(e), payCtx(trial)).find(x => x.id === e.id);
  const temps = P.people.filter(p => p.payAs === 'hour');
  const coms = P.people.filter(p => p.payAs === 'com');
  return { ...P, temps, coms, tempCost: P.helperCost, cost: P.kmCost, perf: P.distributable, n: coms.length, km: P.km, kmCost: P.kmCost };
}
function jobPayOld(e, ov = {}) {
  const crew = (e.crew || []).map(c => ({ ...c, st: staffById(c.sid) })).filter(c => c.st);
  const temps = crew.filter(c => !isCom(c.st)).map(c => { const hours = has(ov.hours?.[c.sid]) ? +ov.hours[c.sid] : hoursOf(e, c), wage = +c.wage || 0; return { ...c, hours, wage, pay: Math.round(hours * wage) }; });
  const tempCost = temps.reduce((s, c) => s + c.pay, 0);
  const km = +e.km || 0, kmCost = Math.round(km * rules().kmRate), cost = kmCost + (+e.extraCost || 0);
  const coms = crew.filter(c => isCom(c.st));
  const n = coms.length;
  const trial = has(ov.amount), done = trial ? +ov.amount > 0 : (!!e.done && +e.amount > 0), amount = done ? (trial ? +ov.amount : +e.amount) : 0;
  const perf = done ? amount - cost - tempCost : null;
  const share = done && n ? Math.max(0, perf) / n : null;
  const comsOut = coms.map(c => { const pct = has(ov.pct?.[c.sid]) ? +ov.pct[c.sid] : +c.pct || 0; return { ...c, pct, bonus: 0, pay: done ? Math.round(share * pct / 100) : null }; });
  const by = {}; [...temps, ...comsOut].forEach(c => { by[c.sid] = c; });
  // 每個人照公式領一份；剩下的＝公司留下
  const staffPay = done ? tempCost + comsOut.reduce((s, c) => s + c.pay, 0) : null;
  const keep = done ? amount - cost - staffPay : null;
  return { done, amount, km, kmCost, cost, tempCost, perf, n, share, temps, coms: comsOut, by, staffPay, keep };
}

// ---- 需要人手：還缺幾個人、誰回了「我可以」----
const needOf = e => +e.needHelp || 0;
const assignedCount = e => (e.crew || []).filter(c => staffById(c.sid)).length;
export const missing = e => Math.max(0, needOf(e) - assignedCount(e));
const wantOf = (st, eid) => ackOf(st, eid).want || '';
// 行事曆當天清單的「🙋」：發布到員工頁（比現在多要 1 人）；已發布的再按一次＝取消
export const isPublished = e => missing(e) > 0;
export async function togglePublish(id) {
  const e = db.get('events', id); if (!e) return;
  if (isPublished(e)) {
    await db.update('events', id, { needHelp: 0 });
    C.toast('已取消發布');
  } else {
    await db.update('events', id, { needHelp: assignedCount(e) + 1 });
    C.toast(staffList().length ? '已發布到員工頁，助手按「我可以」後到「員工」頁派他' : '已發布；但還沒有員工，先到「員工」頁新增');
  }
  publishSoon(500);
  return true;
}

// ---- 行事曆上顯示誰去：月曆短的「👷阿明·小華」，清單長的加狀態「👷阿明👍 小華⏳」----
const ackIcon = (st, eid) => { const a = ackOf(st, eid); return a.end ? '✅' : a.start ? '🚚' : a.got ? '👍' : '⏳'; };
export function crewTag(e, long) {
  const list = (e.crew || []).map(c => staffById(c.sid)).filter(Boolean);
  const miss = missing(e), yes = miss ? staffList().filter(st => !list.includes(st) && wantOf(st, e.id) === 'yes').length : 0;
  // 還缺人：🙋缺1（有人回「我可以」再加 ✋1）
  const need = miss ? `🙋缺${miss}${yes ? ` ✋${yes}` : ''}` : '';
  if (!list.length) return need;
  return '👷' + (long ? list.map(st => st.name + ackIcon(st, e.id)).join(' ') : list.map(st => st.name).join('·')) + (need ? ' ' + need : '');
}
// 派工檢視：有派人或還在找人的工作；選了某個員工就只看他的
export const hasCrew = (e, sid) => sid ? (e.crew || []).some(c => c.sid === sid) : ((e.crew || []).some(c => staffById(c.sid)) || needOf(e) > 0);

// 對話框打「@阿明」：找名字（全名優先；不然名字裡有這幾個字也算，例如「@阿明」→「陳阿明」）
export const staffByName = n => {
  n = String(n || '').trim(); if (!n) return null;
  const list = staffList();
  return list.find(s => s.name === n) || list.find(s => s.name.startsWith(n) || n.startsWith(s.name)) || list.find(s => s.name.includes(n)) || null;
};
const crewEntry = (st, old = {}) => ({
  sid: st.id,
  pct: old.pct ?? staffPct(st),
  wage: old.wage ?? (+st.wage || 0),
  hours: +old.hours || 0,
  payAs: old.payAs || (isCom(st) ? 'com' : 'hour'),
  bonus: +old.bonus || 0,
  junkParts: old.junkParts || JUNK_PARTS.map(p => p[0]),
  wasteParts: old.wasteParts || WASTE_PARTS.map(p => p[0]),
  clockIn: old.clockIn || '', clockOut: old.clockOut || '', hoursSet: !!old.hoursSet,
});
export async function assignCrew(eid, sids) {
  const e = db.get('events', eid); if (!e || !sids.length) return;
  const old = new Map((e.crew || []).map(c => [c.sid, c]));
  const crew = [...(e.crew || [])];
  for (const sid of sids) { const st = staffById(sid); if (st && !old.has(sid)) crew.push(crewEntry(st)); }
  await db.update('events', eid, { crew });
  publishSoon(500);
}

// ================= 工作行程裡的「派工」 =================
// 由上到下：需要人手（通知所有助手、看誰回「我可以」）→ 我也去／直接勾人 → 地址、注意事項 → 薪水試算 → 儲存
const ACK_TXT = a => a.end ? '✅ 已結束' : a.start ? '🚚 已開始' : a.got ? '👍 已收到' : '⏳ 還沒看';
const WANT_TXT = { yes: '✋ 我可以', no: '🙅 沒空', '': '⏳ 還沒回' };
// 需要人手的區塊：還缺幾人、每個助手回了什麼、「派他去」
function needBoxHtml(e) {
  const need = needOf(e), miss = missing(e); if (!need) return '';
  const on = new Set((e.crew || []).map(c => c.sid)), rank = { yes: 0, '': 1, no: 2 };
  const others = staffList().filter(st => !on.has(st.id)).sort((a, b) => rank[wantOf(a, e.id)] - rank[wantOf(b, e.id)]);
  return `<div class="need-box"><b>${miss ? `還缺 ${miss} 人` : '人手已經夠了 👍'}</b>（已派 ${assignedCount(e)}／需要 ${need}）
      ${miss ? others.map(st => { const w = wantOf(st, e.id); return `<div class="need-line ${w}"><span>${esc(st.name)}</span><span>${WANT_TXT[w]}</span>${w !== 'no' ? `<button type="button" class="${w === 'yes' ? 'primary' : ''}" data-s-take="${st.id}">派他去</button>` : ''}</div>`; }).join('') : ''}
      ${miss ? '<button type="button" data-s-lineall>📣 用賴通知助手（可選群組）</button>' : ''}</div>`;
}
// 分頁籤的標籤：「👷 派工 2」「💰 薪水」；還缺人時派工後面加紅點
export function crewTabLabel(e) {
  const n = assignedCount(e), miss = missing(e);
  return `👷 派工${n ? ' ' + n : ''}${miss ? ' <i class="dot"></i>' : ''}`;
}
// ---- 工作單：地址、物品、注意事項（有報價單就從報價單帶）----
const quoteOf = e => e.quoteId ? db.quotesAll().find(q => q.id === e.quoteId) : null;
function quoteItemsText(q) {
  if (!q?.items?.length) return '';
  return q.items.map(i => i.lines?.length ? `${i.name}：${i.lines.map(l => l.n + (+l.q > 1 ? ' ×' + l.q : '')).join('、')}` : i.name).join('\n');
}
export const itemsOf = e => e.jobItems ?? quoteItemsText(quoteOf(e));
export const fromAddrOf = e => e.fromAddr || quoteOf(e)?.from || '';
export const toAddrOf = e => e.toAddr || quoteOf(e)?.to || '';
const trucksOf = e => +((String(e.title || '').match(/(?:^|\s)([2-9])\s*[xX×*＊]/) || [])[1] || 1);
// 自動整理注意事項：樓梯、特別服務、兩車、報價單上的備註
export function autoNote(e) {
  const out = [], code = L.codes(), q = quoteOf(e);
  const stairs = (f, w) => { const n = parseInt(f, 10); if (n >= 2) out.push(`${w} ${n} 樓，沒有電梯要走樓梯`); };
  stairs(e.fromFloor, '搬出'); stairs(e.toFloor, '搬入');
  const sv = (e.services || []).filter(s => ['5', '6', '7', '8', '9'].includes(s)).map(s => code[s] || s);
  if (sv.length) out.push('這趟有：' + sv.join('、'));
  if (trucksOf(e) > 1) out.push(`要跑 ${trucksOf(e)} 車`);
  if (q?.note) out.push(q.note.trim());
  if (q?.custNote) out.push('客人說：' + q.custNote.trim());
  return out.join('\n');
}
export const PAYWAY = { cash: '💵 收現金', transfer: '🏦 轉帳', unpaid: '⏳ 還沒收' };

// 一趟工作的工作單（放在同一個 .crew 裡，儲存時一起存）：工作內容 → 誰去 → 薪水
export function crewHtml(e) {
  const list = staffList(), on = new Map((e.crew || []).map(c => [c.sid, c]));
  const need = needOf(e), amt0 = e.done && +e.amount ? +e.amount : '';
  const floorTxt = f => f === '' || f == null ? '' : +f === 0 ? '（有電梯）' : `（${f} 樓）`;
  const row = st => { const c = on.get(st.id), a = ackOf(st, e.id), w = wantOf(st, e.id);
    return `<div class="cw-row ${c ? 'on' : ''}"><label class="check"><input type="checkbox" data-s-pick="${st.id}" ${c ? 'checked' : ''}><b>${esc(st.name)}</b><small class="muted">${isCom(st) ? esc(st.tier) : '時薪 ' + money(st.wage)}</small></label>
      <span class="cw-st">${c ? ACK_TXT(a) : w === 'yes' && need ? '<em class="g">✋ 說可以</em>' : ''}</span>
      ${c ? `<button type="button" class="sm" data-s-line="${st.id}">傳賴</button>` : ''}</div>`; };
  const pw = e.payWay || (e.done ? '' : '');
  return `<div class="crew" data-s-eid="${e.id}">
  <div class="ev-pane" data-pane="order"><h4 class="pane-h">📋 工作單</h4>
    <div class="wo-info">
      <div><span>時間</span><b>${md(e.date)} ${e.allDay || !e.time ? '全天' : e.time + (e.endTime ? '–' + e.endTime : '')}</b></div>
      <div><span>車</span><b>${esc(e.truck ? e.truck + ' 噸' : '')}${trucksOf(e) > 1 ? `，${trucksOf(e)} 車` : ''}</b></div>
      ${e.client ? `<div><span>客人</span><b>${esc(e.client)}</b></div>` : ''}
    </div>
    <label>搬出地址 <small class="muted">${floorTxt(e.fromFloor)}</small><input data-s-faddr value="${esc(fromAddrOf(e))}" placeholder="例：台中市北區○○路 100 號"></label>
    <label>搬入地址 <small class="muted">${floorTxt(e.toFloor)}</small><input data-s-taddr value="${esc(toAddrOf(e))}" placeholder="例：台中市西屯區○○路 50 號"></label>
    <label>物品<textarea data-s-items rows="3" placeholder="例：冰箱 ×1、雙人床、紙箱約 20 箱">${esc(itemsOf(e))}</textarea></label>
    <label>注意事項 <button type="button" class="sm" data-s-autonote>🪄 自動整理</button><textarea data-s-note rows="3" placeholder="例：冰箱要加高、社區要先登記、停車位置">${esc(e.staffNote ?? '')}</textarea></label>
    <div class="wo-pay"><span>收錢</span>${Object.entries(PAYWAY).map(([k, t]) => `<label class="chip-r"><input type="radio" name="pw-${e.id}" value="${k}" data-s-payway ${pw === k ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>
    ${e.done ? `<p class="muted">實收 <b>${money(e.amount)}</b></p>` : ''}
  </div>
  <div class="ev-pane" data-pane="crew"><h4 class="pane-h">👷 誰去</h4>
    <div class="cw-list">
      ${list.map(row).join('')}
    </div>
    ${list.length ? `<div class="need-row"><label class="check"><input type="checkbox" data-s-need ${need ? 'checked' : ''}> 🙋 還需要人手，通知所有助手</label>
      <span class="need-n">共要 <input type="number" min="1" step="1" inputmode="numeric" class="inline" data-s-needn value="${need || 1}"> 人</span></div>
    ${needBoxHtml(e)}` : '<p class="muted">還沒有員工，要找人幫忙先到「⚙ 管理員工」新增。</p>'}
  </div>
  <div class="ev-pane" data-pane="pay"><h4 class="pane-h">💰 這趟薪水</h4>
    <div class="pc-out" data-s-outs></div>
    <p class="muted" data-s-sum></p>
    ${usesNewPay(e.date) ? newPayFields(e, list, on) : `<div class="paycalc"><h5>試算 <small class="muted">改數字馬上重算</small></h5>
      <div class="pc-row"><span>收款</span><input type="number" min="0" inputmode="numeric" data-s-amt value="${amt0}" placeholder="${e.done ? '' : '還沒完成，可填預估'}"></div>
      <div class="pc-row"><span>外縣市來回公里</span><input type="number" min="0" inputmode="numeric" data-s-km value="${esc(e.km || '')}" placeholder="台中市內 0"></div>
      <div class="pc-row"><span>其他成本</span><input type="number" min="0" inputmode="numeric" data-s-extra value="${esc(e.extraCost || '')}" placeholder="0"></div>
      ${list.map(st => { const c = on.get(st.id) || crewEntry(st); return `<div class="pc-row ${on.has(st.id) ? '' : 'hide'}" data-s-row-of="${st.id}"><span>${esc(st.name)}</span>
        ${isCom(st) ? `<span class="pc-in"><input type="number" min="0" max="100" class="inline" data-s-pct="${st.id}" value="${c.pct}"> %</span>`
          : `<span class="pc-in"><input type="number" min="0" step="0.5" class="inline" data-s-hours="${st.id}" value="${+c.hours || ''}" placeholder="${hoursOf(e, c)}"> 小時</span>`}</div>`; }).join('')}
    </div>`}
  </div>
  <button type="button" class="primary wide" data-s-save>儲存工作單</button>
  </div>`;
}
const hmLocal = iso => { if (!iso) return ''; const d = new Date(iso); if (isNaN(d)) return String(iso).slice(11, 16); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
// 只接受 24 小時制，例如 09:10、17:00、910、1700。不出現上午／下午。
export function normHm(s) {
  const t = String(s || '').trim().replace(/[^\d:]/g, '');
  const m = t.match(/^(\d{1,2}):(\d{2})$/) || t.match(/^(\d{1,2})(\d{2})$/);
  if (!m) return '';
  const h = +m[1], min = +m[2];
  if (h > 23 || min > 59) return '';
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}
const isoOn = (date, hm) => { const t = normHm(hm); return t ? new Date(`${date}T${t}:00`).toISOString() : ''; };
function newPayFields(e, list, on) {
  const amt0 = e.done && +e.amount ? +e.amount : '';
  const out = e.outCity != null ? !!e.outCity : +e.km > 0;
  const parts = (sid, key, defs, cur) => defs.map(([id, , name]) => `<label class="chip-r"><input type="checkbox" data-s-part="${key}" data-sid="${sid}" value="${id}" ${cur.includes(id) ? 'checked' : ''}><span>${name}</span></label>`).join('');
  return `<div class="paycalc"><h5>這趟收入與油資 <small class="muted">沒拆的話，整筆實收當搬家業績</small></h5>
    <div class="pc-row"><span>收款</span><input type="number" min="0" inputmode="numeric" data-s-amt value="${amt0}" placeholder="${e.done ? '' : '還沒完成，可填預估'}"></div>
    <div class="pc-row"><span>搬家</span><input type="number" min="0" data-s-move value="${esc(e.payMove || '')}" placeholder="空白＝用收款"></div>
    <div class="pc-row"><span>清運</span><input type="number" min="0" data-s-junk value="${esc(e.payJunk || '')}" placeholder="0"></div>
    <div class="pc-row"><span>廢棄物</span><input type="number" min="0" data-s-waste value="${esc(e.payWaste || '')}" placeholder="0"></div>
    <div class="pc-row"><span>打包</span><input type="number" min="0" data-s-pack value="${esc(e.payPack || '')}" placeholder="0"></div>
    <div class="pc-row"><span>資源回收</span><input type="number" min="0" data-s-recycle value="${esc(e.payRecycle || '')}" placeholder="0"></div>
    <label class="check"><input type="checkbox" data-s-outcity ${out ? 'checked' : ''}> 有出外縣市（油資＝來回公里 × 15，無條件捨去到百元）</label>
    <div class="pc-row"><span>來回公里</span><input type="number" min="0" inputmode="numeric" data-s-km value="${esc(e.km || '')}" placeholder="台中市內免填"></div>
    ${list.map(st => { const c = on.get(st.id) || crewEntry(st), a = ackOf(st, e.id); const cin = c.clockIn || a.start || '', cout = c.clockOut || a.end || '';
      return `<div class="pay-person ${on.has(st.id) ? '' : 'hide'}" data-s-row-of="${st.id}">
        <b>${esc(st.name)}</b>
        <div class="pc-row"><span>抵達</span><input type="text" inputmode="numeric" maxlength="5" autocomplete="off" placeholder="09:10" data-s-in="${st.id}" value="${hmLocal(cin)}"></div>
        <div class="pc-row"><span>完成</span><input type="text" inputmode="numeric" maxlength="5" autocomplete="off" placeholder="17:00" data-s-out="${st.id}" value="${hmLocal(cout)}"></div>
        <div class="pc-row"><span>時數</span><input type="number" min="0" step="0.5" data-s-hours="${st.id}" value="${c.hoursSet ? esc(c.hours) : ''}" placeholder="${hoursOf(e, c) || '0'}"></div>
        <div class="pc-row"><span>時薪</span><input type="number" min="0" data-s-wage="${st.id}" value="${esc(c.wage ?? st.wage ?? '')}"></div>
        <div class="pc-row"><span>抽成 %</span><input type="number" min="0" max="100" data-s-pct="${st.id}" value="${esc(c.pct ?? staffPct(st))}"></div>
        <div class="pc-row"><span>獎金</span><input type="number" min="0" data-s-bonus="${st.id}" value="${esc(c.bonus || '')}" placeholder="0"></div>
        <div class="pay-as"><button type="button" data-s-as="com" data-sid="${st.id}" class="${payAsOf(c, st) === 'com' ? 'on' : ''}">算抽成</button>
          <button type="button" data-s-as="hour" data-sid="${st.id}" class="${payAsOf(c, st) === 'hour' ? 'on' : ''}">算時薪</button></div>
        <div class="muted">清運誰做了哪段</div><div class="wo-pay">${parts(st.id, 'junkParts', JUNK_PARTS, c.junkParts || JUNK_PARTS.map(p => p[0]))}</div>
        <div class="muted">廢棄物誰做了哪段</div><div class="wo-pay">${parts(st.id, 'wasteParts', WASTE_PARTS, c.wasteParts || WASTE_PARTS.map(p => p[0]))}</div>
        <div class="pay-both" data-s-both="${st.id}"></div>
        <button type="button" class="wide" data-s-confirm="${st.id}">確認這人的時間與時數</button>
      </div>`; }).join('')}
  </div>`;
}
// 把畫面上的工作單讀成一筆行程（還沒存），試算和儲存都用這個
const numOr = (v, d) => v === '' || v == null ? d : +v;
function readBox(box) {
  const e = db.get('events', box.dataset.sEid), val = s => box.querySelector(s)?.value ?? '';
  const crew = [...box.querySelectorAll('[data-s-pick]:checked')].map(i => {
    const st = staffById(i.dataset.sPick), o = (e.crew || []).find(c => c.sid === st.id) || {};
    // 派工當下的抽成 %、時薪記在這趟工作上，之後調整等級不影響已派的工作
    if (!usesNewPay(e.date)) return isCom(st) ? { sid: st.id, pct: numOr(val(`[data-s-pct="${st.id}"]`), o.pct ?? tierPct(st.tier)) }
      : { sid: st.id, wage: o.wage ?? (+st.wage || 0), hours: +val(`[data-s-hours="${st.id}"]`) || 0 };
    const hoursRaw = val(`[data-s-hours="${st.id}"]`);
    const partsOf = key => [...box.querySelectorAll(`[data-s-part="${key}"][data-sid="${st.id}"]:checked`)].map(x => x.value);
    const asBtn = box.querySelector(`[data-s-as].on[data-sid="${st.id}"]`);
    return { sid: st.id, pct: numOr(val(`[data-s-pct="${st.id}"]`), o.pct ?? staffPct(st)), wage: numOr(val(`[data-s-wage="${st.id}"]`), o.wage ?? (+st.wage || 0)),
      hours: hoursRaw === '' ? (+o.hours || 0) : +hoursRaw, hoursSet: hoursRaw !== '' || !!o.hoursSet,
      payAs: asBtn?.dataset.sAs || o.payAs || (isCom(st) ? 'com' : 'hour'), bonus: +val(`[data-s-bonus="${st.id}"]`) || 0,
      junkParts: partsOf('junkParts'), wasteParts: partsOf('wasteParts'),
      clockIn: isoOn(e.date, val(`[data-s-in="${st.id}"]`)) || o.clockIn || '', clockOut: isoOn(e.date, val(`[data-s-out="${st.id}"]`)) || o.clockOut || '' };
  });
  const needBox = box.querySelector('[data-s-need]');
  const rec = { ...e, crew, km: +val('[data-s-km]') || 0, extraCost: +val('[data-s-extra]') || 0,
    needHelp: needBox?.checked ? Math.max(1, Math.round(+val('[data-s-needn]') || 1)) : 0,
    fromAddr: val('[data-s-faddr]').trim(), toAddr: val('[data-s-taddr]').trim(), staffNote: val('[data-s-note]').trim(),
    jobItems: val('[data-s-items]').trim(), payWay: box.querySelector('[data-s-payway]:checked')?.value || '' };
  if (usesNewPay(e.date)) Object.assign(rec, {
    payMove: +val('[data-s-move]') || 0, payJunk: +val('[data-s-junk]') || 0, payWaste: +val('[data-s-waste]') || 0,
    payPack: +val('[data-s-pack]') || 0, payRecycle: +val('[data-s-recycle]') || 0,
    outCity: !!box.querySelector('[data-s-outcity]')?.checked,
  });
  return rec;
}

// 試算：每個人拿多少、業績怎麼算、公司留下多少（畫面上的數字一改就重算）
export function calcBox(box) {
  if (!box?.dataset.sEid) return;
  const e = db.get('events', box.dataset.sEid), e2 = readBox(box), amt = box.querySelector('[data-s-amt]').value;
  const hours = {}, pct = {}, bonus = {};
  e2.crew.forEach(c => { if (c.hoursSet) hours[c.sid] = +c.hours || 0; if (c.pct != null) pct[c.sid] = +c.pct; bonus[c.sid] = +c.bonus || 0; });
  const P = jobPay(e2, { ...(amt !== '' ? { amount: +amt } : {}), hours, pct, bonus });
  for (const row of box.querySelectorAll('[data-s-row-of]')) row.classList.toggle('hide', !box.querySelector(`[data-s-pick="${row.dataset.sRowOf}"]`)?.checked);
  box.querySelectorAll('.cw-row').forEach(r => { const i = r.querySelector('input'); if (i) r.classList.toggle('on', i.checked); });
  const people = [...e2.crew.map(c => ({ ...P.by[c.sid], st: staffById(c.sid) }))];
  if (P.newRules) {
    box.querySelector('[data-s-outs]').innerHTML = !people.length ? '<p class="muted">先在「👷 誰去」勾要去的人。</p>'
      : people.map(x => slipCard(x)).join('') + (P.done ? `<div class="pc-big keep"><span>🏢 公司留下<small>可分配的一半，加上沒分完的 %</small></span><b>${money(P.keep)}</b></div>` : '');
    box.querySelector('[data-s-sum]').innerHTML = !P.done ? '' : `可分配 ${money(P.distributable)} ＝ 業績 ${money(P.rev.total)}${P.helperCost ? ` − 時薪助手 ${money(P.helperCost)}` : ''}${P.kmCost ? ` − 油資 ${money(P.kmCost)}` : ''}。公司先拿一半 ${money(P.half)}。`;
    people.forEach(x => {
      const el = box.querySelector(`[data-s-both="${x.sid}"]`); if (!el) return;
      const com = previewAs(e2, x.sid, 'com', amt);
      const hour = previewAs(e2, x.sid, 'hour', amt);
      el.innerHTML = `<span>抽成 ${com == null ? '—' : money(com)}</span><span>時薪 ${hour == null ? '—' : money(hour)}</span>`;
    });
    return;
  }
  box.querySelector('[data-s-outs]').innerHTML = !people.length ? '<p class="muted">先在「👷 誰去」勾要去的人。</p>'
    : people.map(x => `<div class="pc-big"><span>${esc(x.st.name)}<small>${isCom(x.st) ? `抽成 ${x.pct}%` : `${x.hours} 小時 × ${money(x.wage)}`}</small></span><b>${x.pay != null ? money(x.pay) : '<small>填收款後算</small>'}</b></div>`).join('')
      + (P.done ? `<div class="pc-big keep"><span>🏢 公司留下<small>收款 − 成本 − 所有人薪水</small></span><b>${money(P.keep)}</b></div>` : '');
  box.querySelector('[data-s-sum]').innerHTML = !people.length || !P.done ? ''
    : `${e.done || !amt ? '' : '⚠ 試算（還沒完成）<br>'}業績 ${money(P.perf)} ＝ 收款 ${money(P.amount)}${P.kmCost ? ` − 油資 ${money(P.kmCost)}` : ''}${P.cost - P.kmCost ? ` − 成本 ${money(P.cost - P.kmCost)}` : ''}${P.tempCost ? ` − 時薪 PT ${money(P.tempCost)}` : ''}，÷ ${P.n} 人`;
}
function slipCard(x) {
  const s = x.slip;
  if (!s) return `<div class="pc-big"><span>${esc(x.st.name)}<small>${x.payAs === 'com' ? `抽成 ${x.pct}%` : `${x.hours} 小時`}</small></span><b><small>填收款或時數後算</small></b></div>`;
  return `<div class="pay-slip"><b>${esc(x.st.name)}</b><span>${x.payAs === 'com' ? '抽成' : '時薪'}</span>
    <div>底薪 <b>${money(s.base)}</b></div><div>加班 <b>${money(s.ot)}</b></div><div>獎金 <b>${money(s.bonus)}</b></div><div>餐費 <b>${money(s.meal)}</b></div>
    <div class="sum">合計 <b>${money(s.total)}</b></div></div>`;
}
function previewAs(e, sid, payAs, amt) {
  const crew = (e.crew || []).map(c => c.sid === sid ? { ...c, payAs } : c);
  const P = jobPay({ ...e, crew }, amt !== '' ? { amount: +amt } : {});
  return P.by[sid]?.slip?.total ?? P.by[sid]?.pay ?? null;
}

export async function saveCrew(box, quiet) {
  const id = box.dataset.sEid; if (!db.get('events', id)) return;
  const rec = readBox(box);
  const { crew, km, extraCost, needHelp, fromAddr, toAddr, staffNote, jobItems, payWay } = rec;
  const patch = { crew, km, extraCost, needHelp, fromAddr, toAddr, staffNote, jobItems, payWay };
  if (usesNewPay(rec.date)) Object.assign(patch, { payMove: rec.payMove, payJunk: rec.payJunk, payWaste: rec.payWaste, payPack: rec.payPack, payRecycle: rec.payRecycle, outCity: rec.outCity });
  await db.update('events', id, patch);
  publishSoon(500);
  if (quiet) return;
  C.toast(needHelp && missing(db.get('events', id)) ? '已儲存，助手頁會跳出這趟工作' : unassigned(db.get('events', id)) ? '已儲存（這趟還沒派人）' : '已儲存');
  openCrew(id); // 存好回到工作單
}
// 只更新派工這一塊，上面其他內容不動
function refreshBox(id) {
  const box = document.querySelector(`.crew[data-s-eid="${id}"]`); if (!box) return;
  box.outerHTML = crewHtml(db.get('events', id));
  const tl = document.querySelector('[data-crew-tab]'); if (tl) tl.innerHTML = crewTabLabel(db.get('events', id));
  calcBox(document.querySelector(`.crew[data-s-eid="${id}"]`));
}
// 行程內容畫面打開後呼叫：把試算填好
export const initBox = () => document.querySelectorAll('.crew[data-s-eid]').forEach(calcBox);
function lineText(st, e) {
  const t = e ? `${md(e.date)}${e.time ? ' ' + e.time : ''} ${e.from || ''}${e.to && e.to !== e.from ? '→' + e.to : ''} 這趟工作派給你，詳細內容請看：` : '你的工作和薪水都在這裡：';
  return `${st.name} 你好，${t}\n${linkOf(st)}`;
}
const sendLine = text => window.open('https://line.me/R/msg/text/?' + encodeURIComponent(text), '_blank');
async function copy(text) { try { await navigator.clipboard.writeText(text); C.toast('已複製連結'); } catch { prompt('複製這個連結：', text); } }

// ================= 設定 → 員工 =================
export function openStaffEditor() {
  const R = rules(), list = staffList();
  C.openModal(`${C.modalHead('員工')}
  <section><h4>抽成等級</h4><p class="muted">改了只影響之後派的工作，已經派好的照原本的 %。</p>
    ${R.tiers.map((t, i) => `<div class="row"><input data-s-tname="${i}" value="${esc(t.name)}" class="inline"><input type="number" min="0" max="100" data-s-tpct="${i}" value="${t.pct}" class="inline"> %</div>`).join('')}
    <label>外縣市油資：來回每公里 $<input type="number" min="0" data-s-kmrate value="${R.kmRate}" class="inline"></label>
    <label>臨時 PT 沒填時數時，預設算幾小時<input type="number" min="0" step="0.5" data-s-th value="${R.tempHours}" class="inline"></label>
    <label class="check"><input type="checkbox" data-s-photoreq ${R.photoRequired ? 'checked' : ''}> 一定要拍「搬完照片」才能按完成</label>
    <p class="muted">2027 年起：可分配＝各項業績 − 時薪助手 − 外縣市油資。公司先拿一半，抽成的人再拿一半 × 自己的 %。時薪一天超過 9 小時的部分 × 1.33。每人每天餐費 100。2026 年以前的工作仍用舊算法。</p>
    <button type="button" data-s-rules>儲存</button></section>
  <section><h4>員工名單</h4>
    ${list.length ? list.map(st => `<div class="staff-row" data-s-row="${st.id}">
      <input data-f="name" value="${esc(st.name)}" class="inline">
      <select data-f="role">${Object.entries(ROLES).map(([v, t]) => `<option value="${v}" ${st.role === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
      ${isCom(st) ? `<select data-f="tier">${R.tiers.map(t => `<option ${t.name === st.tier ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select><label class="inline-l">% <input type="number" min="0" max="100" data-f="pct" value="${esc(st.pct ?? staffPct(st))}" class="inline"></label>` : ''}
      <label class="inline-l">時薪 $<input type="number" min="0" data-f="wage" value="${esc(st.wage || '')}" class="inline"></label>
      <span class="row"><button type="button" data-s-line="${st.id}">傳連結到賴</button><button type="button" data-s-copy="${st.id}">複製連結</button><button type="button" data-s-open="${st.id}">預覽</button><button type="button" class="danger" data-s-del="${st.id}">刪除</button></span></div>`).join('') : '<p class="muted">還沒有員工。</p>'}
  </section>
  <section><h4>新增員工</h4>
    <div class="row"><input id="s-new-name" placeholder="名字，例：小明" class="inline"><select id="s-new-role">${Object.entries(ROLES).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></div>
    <button type="button" class="primary" data-s-add>新增</button></section>
  ${db.getMode() === 'cloud' && db.boardError() ? `<p class="note">員工頁還連不上雲端：要先在 Firebase 加上「firestore-staff.rules.txt」的規則。</p>` : ''}`);
}

async function saveStaff(list) { await db.saveSettings({ staff: list }); publishSoon(500); }

// ================= 寫到員工頁 =================
// 每個員工一份：臨時 PT 只放最近 7 天以後的工作；抽成的人放上個月 1 號以後的（看得到本月、上月薪水）
function boardOf(st) {
  const from = isCom(st) ? ymd(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)) : addDays(today(), -7);
  const code = L.codes(), tomorrow = addDays(today(), 1);
  const jobs = db.all('events').filter(e => e.type === 'job' && e.date >= from && (e.crew || []).some(c => c.sid === st.id))
    .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))
    .map(e => {
      const P = jobPay(e), me = P.by[st.id];
      const mates = [...(e.crew || []).filter(c => c.sid !== st.id).map(c => staffById(c.sid)?.name).filter(Boolean)];
      const j = {
        id: e.id, date: e.date, time: e.allDay ? '' : e.time || '', endTime: e.allDay ? '' : e.endTime || '',
        from: e.from || '', to: e.to || '', fromFloor: e.fromFloor ?? '', toFloor: e.toFloor ?? '', truck: e.truck || '',
        services: (e.services || []).filter(s => s !== '0').map(s => code[s] || s), trucks: (String(e.title || '').match(/(?:^|\s)([2-9])\s*[xX×*＊]/) || [])[1] || '1',
        fromAddr: fromAddrOf(e), toAddr: toAddrOf(e), note: e.staffNote || '', items: itemsOf(e) || '', mates, done: !!e.done,
        // 客人稱呼只在前一天到隔天顯示
        client: e.date >= addDays(today(), -1) && e.date <= tomorrow ? (e.client || '') : '',
      };
      if (P.newRules && me?.slip) Object.assign(j, { pay: me.slip.total, slip: me.slip, payAs: me.payAs, hours: me.hours, wage: me.wage, pct: me.pct, tier: st.tier || '' });
      else if (isCom(st)) Object.assign(j, { pay: me?.pay ?? null, pct: me?.pct ?? 0, tier: st.tier || '', bonus: me?.bonus || 0, amount: P.done ? P.amount : null, cost: P.cost, tempCost: P.tempCost, perf: P.perf, n: P.n });
      else Object.assign(j, { pay: me?.pay ?? null, hours: me?.hours ?? null, wage: me?.wage ?? 0, hoursSet: !!(+((e.crew || []).find(c => c.sid === st.id) || {}).hours) });
      return j;
    });
  // 還缺人的工作（沒派給他的）：所有助手都看得到，按「我可以／沒空」；不放客人名字和金額
  const open = db.all('events').filter(e => e.type === 'job' && !e.done && e.date >= today() && missing(e) > 0 && !(e.crew || []).some(c => c.sid === st.id))
    .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))
    .map(e => ({ id: e.id, date: e.date, time: e.allDay ? '' : e.time || '', endTime: e.allDay ? '' : e.endTime || '', from: e.from || '', to: e.to || '',
      fromFloor: e.fromFloor ?? '', toFloor: e.toFloor ?? '', services: (e.services || []).filter(s => s !== '0').map(s => code[s] || s), need: missing(e), note: e.staffNote || '' }));
  return { ownerUid: db.uidOf() || 'local', name: st.name, role: st.role, wage: isCom(st) ? 0 : +st.wage || 0, photoRequired: !!rules().photoRequired, json: JSON.stringify(jobs), open: JSON.stringify(open) };
}

const last = new Map();
let timer = null;
async function publish() {
  for (const st of staffList()) {
    if (!st.token) continue;
    const b = boardOf(st), key = JSON.stringify(b);
    if (last.get(st.token) === key) continue;
    const cur = db.boardGet(st.token);
    if (cur && cur.json === b.json && cur.open === b.open && cur.name === b.name && cur.role === b.role && cur.wage === b.wage && cur.photoRequired === b.photoRequired) { last.set(st.token, key); continue; }
    try { await db.setBoard(st.token, { ...b, updatedAt: new Date().toISOString() }); last.set(st.token, key); }
    catch (err) { console.warn('員工頁更新失敗（Firebase 規則還沒加？）', err); }
  }
}
export const publishSoon = (ms = 3000) => { clearTimeout(timer); timer = setTimeout(publish, ms); };
// 助手按了「我可以」：App 跳通知
const seenWant = new Set(); let wantReady = false;
function watchWants() {
  const news = [];
  for (const st of staffList()) for (const [eid, a] of Object.entries(db.boardGet(st.token)?.acks || {})) {
    const k = `${st.id}|${eid}|${a.want}|${a.wantAt}`; if (a.want !== 'yes' || seenWant.has(k)) continue;
    seenWant.add(k); const e = db.get('events', eid);
    if (wantReady && e && missing(e) > 0 && !(e.crew || []).some(c => c.sid === st.id)) news.push(`✋ ${st.name} 說 ${md(e.date)} ${e.from || ''}${e.to && e.to !== e.from ? '→' + e.to : ''} 可以去`);
  }
  wantReady = true;
  document.querySelectorAll('.crew[data-s-eid] .need-box').forEach(nb => { const e = db.get('events', nb.closest('.crew').dataset.sEid); if (e) nb.outerHTML = needBoxHtml(e); });
  if (news.length && C) { C.toast(news.join('\n')); C.render?.(); }
}
export function start() { db.onChange(() => { publishSoon(); watchWants(); }); publishSoon(1000); setTimeout(watchWants, 1500); }

// ================= 薪資表（整個月）=================
const ym = d => d.slice(0, 7);
let payMonth = ym(today());
export function payrollRows(month) {
  const rows = [];
  const jobs = db.all('events').filter(e => e.type === 'job' && ym(e.date) === month && (e.crew || []).some(c => staffById(c.sid))).sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
  if (month >= NEW_PAY_FROM) {
    const pays = payMonthJobs(jobs, payCtx());
    for (const P of pays) {
      const e = jobs.find(j => j.id === P.id);
      for (const c of P.people) rows.push({ e, st: c.st, P, c, com: c.payAs === 'com' });
    }
    return rows;
  }
  for (const e of jobs) {
    const P = jobPay(e);
    const past = e.done || e.date <= today();
    for (const c of [...P.temps, ...P.coms]) rows.push({ e, st: c.st, P, c: !isCom(c.st) && !past ? { ...c, pay: null } : c, com: isCom(c.st) });
  }
  return rows;
}
// 這個月公司留下多少：做完的工作，收款 − 成本 − 所有人薪水
const monthKeep = month => db.all('events').filter(e => e.type === 'job' && e.done && ym(e.date) === month).reduce((s, e) => s + (jobPay(e).keep || 0), 0);
export function openPayroll(month = payMonth) {
  payMonth = month;
  C.openModal(`${C.modalHead('💰 薪資表')}${payrollHtml(month)}`);
}
function payrollHtml(month) {
  const [y, m] = month.split('-').map(Number);
  if (month >= NEW_PAY_FROM) return payrollCards(month, y, m);
  const rows = payrollRows(month);
  const by = new Map(); rows.forEach(r => { if (!by.has(r.st.id)) by.set(r.st.id, []); by.get(r.st.id).push(r); });
  const route = e => `${e.from || ''}${e.to && e.to !== e.from ? '→' + e.to : ''}` || evName(e);
  const total = rows.reduce((s, r) => s + (r.c.pay || 0), 0), waiting = rows.filter(r => r.c.pay == null).length, keep = monthKeep(month);
  return `<div class="pay-nav"><button type="button" data-s-pm="-1">‹</button><b>${y} 年 ${m} 月</b><button type="button" data-s-pm="1">›</button></div>
  ${!rows.length ? '<p class="muted">這個月還沒有做完的工作。</p>' : `
  <div class="pay-sum"><span>薪水合計 <b>${money(total)}</b></span><span>🏢 公司留下 <b>${money(keep)}</b></span>${waiting ? `<span class="muted">（${waiting} 筆還沒完成，沒算進去）</span>` : ''}</div>
  ${[...by.values()].map(list => { const st = list[0].st, sub = list.reduce((s, r) => s + (r.c.pay || 0), 0); return `<section class="pay-st"><h4>${esc(st.name)} <small class="muted">${isCom(st) ? esc(st.tier) + '（抽成）' : '時薪 ' + money(st.wage)}</small><span>${money(sub)}</span></h4>
    <table class="pay-tb"><thead><tr><th>日期</th><th>工作</th>${isCom(st) ? '<th>業績</th><th>人數</th><th>%</th>' : '<th>時數</th><th>時薪</th>'}<th>薪水</th></tr></thead><tbody>
    ${list.map(r => `<tr data-s-job="${r.e.id}"><td>${md(r.e.date)}</td><td>${esc(route(r.e))}</td>${r.com ? `<td>${r.P.done ? money(r.P.perf) : '—'}</td><td>${r.P.n}</td><td>${r.c.pct}%</td>` : `<td>${r.c.hours}</td><td>${money(r.c.wage)}</td>`}<td><b>${r.c.pay != null ? money(r.c.pay) : '未完成'}</b></td></tr>`).join('')}
    </tbody></table></section>`; }).join('')}
  <p class="muted">點任一行可以打開那趟工作，改數字試算。</p>
  <button type="button" class="wide" data-s-xls>📥 匯出 Excel</button>`}`;
}
function payrollCards(month, y, m) {
  const jobs = db.all('events').filter(e => e.type === 'job' && ym(e.date) === month);
  const cards = monthCards(payMonthJobs(jobs.filter(e => (e.crew || []).length), payCtx()), staffById);
  const helper = cards.reduce((s, c) => s + c.total, 0);
  const income = L.monthStats(month).workIncome;
  const ratio = helperRatio(helper, income);
  return `<div class="pay-nav"><button type="button" data-s-pm="-1">‹</button><b>${y} 年 ${m} 月</b><button type="button" data-s-pm="1">›</button></div>
    <div class="pay-sum"><div>幫手成本 <b>${money(helper)}</b> ÷ 本月工作收入 <b>${money(income)}</b></div>
    <div>${ratio == null ? '這個月還沒有工作收入' : `佔收入 <b>${Math.round(ratio * 1000) / 10}%</b>`}</div></div>
    ${cards.map(c => `<section class="pay-card"><h4>${esc(c.name)} <span>${money(c.total)}</span></h4>
      <div class="pay-cols"><div>底薪<b>${money(c.base)}</b></div><div>加班<b>${money(c.ot)}</b></div><div>獎金<b>${money(c.bonus)}</b></div><div>餐費<b>${money(c.meal)}</b></div></div>
      ${c.jobs.map(j => `<button type="button" class="pay-job" data-s-job="${j.eid}">${md(j.date)}　合計 ${money(j.slip.total)}</button>`).join('')}
    </section>`).join('') || '<p class="muted">這個月還沒有算出來的薪水。</p>'}
    <button type="button" class="primary wide" data-s-post>記入帳本</button>
    <button type="button" class="wide" data-s-xls>📥 匯出表格</button>`;
}
async function postPayroll(mode) {
  const month = payMonth;
  const jobs = db.all('events').filter(e => e.type === 'job' && ym(e.date) === month);
  const cards = monthCards(payMonthJobs(jobs, payCtx()), staffById);
  const posts = planPayrollPosts({ month, cards, txs: db.all('transactions'), mode, date: today().slice(0, 7) === month ? today() : `${month}-28` });
  for (const p of posts) {
    const { update, ...row } = p;
    if (db.get('transactions', p.id)) await db.update('transactions', p.id, row);
    else await db.add('transactions', row);
  }
  C.toast(mode === 'skip' ? '這次沒有記帳' : `已記入 ${posts.length} 筆幫手薪水`);
  openPayroll(month);
}
function askPostPayroll() {
  const manual = manualHelperTxs(db.all('transactions'), payMonth);
  if (!manual.length) return postPayroll('full');
  const sum = manual.reduce((s, t) => s + (+t.amount || 0), 0);
  C.openModal(`${C.modalHead('這個月已經有手動幫手帳')}
    <p>這個月已經有 ${manual.length} 筆手動「幫手」，合計 ${money(sum)}。要怎麼記入薪水？</p>
    <button type="button" class="wide" data-s-postmode="skip">不記</button>
    <button type="button" class="wide" data-s-postmode="diff">只補差額</button>
    <button type="button" class="primary wide" data-s-postmode="full">仍要記</button>`);
}

// ================= 打卡紀錄（老闆看）=================
const hhmm = iso => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const mapLink = l => `https://www.google.com/maps/search/?api=1&query=${l.lat},${l.lng}`;
// 抵達比約好的時間晚幾分（同一天才比）
function lateMin(e, iso) {
  if (!e.time || e.allDay || !iso) return 0;
  const a = new Date(iso), [h, m] = e.time.split(':').map(Number);
  if (ymd(a) !== e.date) return 0;
  return Math.round((a.getHours() * 60 + a.getMinutes()) - (h * 60 + m));
}
export function trackHtml(e, st) {
  const a = ackOf(st, e.id); if (!a.got && !a.depart && !a.start) return '';
  const late = lateMin(e, a.start), loc = a.loc || {}, ph = a.photos || {};
  const row = (icon, txt, right = '', cls = '') => `<div class="tk ${cls}"><span>${icon}</span><span>${txt}</span><span class="tk-r">${right}</span></div>`;
  return `<div class="track"><b>${esc(st.name)}</b>
    ${a.depart ? row('🚗', `出發 ${hhmm(a.depart)}`, loc.depart ? `<a href="${mapLink(loc.depart)}" target="_blank" rel="noopener">看位置</a>` : '') : ''}
    ${a.start ? row('📍', `抵達 ${hhmm(a.start)}${late > 0 ? `　<b class="late">晚到 ${late} 分</b>` : late < 0 ? '　準時' : ''}`, loc.start ? `<a href="${mapLink(loc.start)}" target="_blank" rel="noopener">看位置</a>` : '<span class="muted">沒記到位置</span>', late > 5 ? 'warn' : '') : ''}
    ${loc.start && e.fromAddr ? row('🧭', `<span data-s-geo="${loc.start.lat},${loc.start.lng}" data-addr="${esc(e.fromAddr)}">比對地址中…</span>`) : ''}
    ${ph.before || ph.after ? row('📷', `搬前 ${ph.before || 0} 張、搬完 ${ph.after || 0} 張`, `<button type="button" class="sm" data-s-photos="${st.id}" data-eid="${e.id}">看照片</button>`) : ''}
    ${a.end ? row('✅', `完成 ${hhmm(a.end)}`, loc.end ? `<a href="${mapLink(loc.end)}" target="_blank" rel="noopener">看位置</a>` : '') : ''}
    ${a.cash ? row('💵', `回報收款 <b>${money(a.cash)}</b>`, e.done ? `<span class="muted">已記帳 ${money(e.amount)}</span>` : `<button type="button" class="sm primary" data-s-cashok="${st.id}" data-eid="${e.id}">確認並記帳</button>`) : ''}
  </div>`;
}
// 抵達位置跟搬出地址差多遠（地址只用到路名，用免費的 OpenStreetMap 查）
const geoCache = new Map(); let geoLast = 0;
async function geocodeRoad(addr) {
  const road = String(addr || '').replace(/\s+/g, '').replace(/[0-9０-９]+\s*(巷|弄|號|樓|之|-).*$/, '');
  if (!road) return null; if (geoCache.has(road)) return geoCache.get(road);
  const gap = Date.now() - geoLast; if (gap < 1100) await new Promise(r => setTimeout(r, 1100 - gap)); geoLast = Date.now();
  try { const j = await (await fetch('https://nominatim.openstreetmap.org/search?format=json&countrycodes=tw&limit=1&q=' + encodeURIComponent(road))).json();
    const p = j[0] ? [+j[0].lat, +j[0].lon] : null; geoCache.set(road, p); return p; } catch { return null; }
}
const km = (a, b) => { const R = 6371, r = x => x * Math.PI / 180, dLa = r(b[0] - a[0]), dLo = r(b[1] - a[1]); const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
export async function checkGeo() {
  for (const el of document.querySelectorAll('[data-s-geo]:not([data-done])')) {
    el.dataset.done = 1; const [la, lo] = el.dataset.sGeo.split(',').map(Number), p = await geocodeRoad(el.dataset.addr);
    if (!p) { el.textContent = '地址查不到，請點「看位置」自己看'; continue; }
    const d = km([la, lo], p);
    el.innerHTML = d <= 1.5 ? '<span class="g">位置符合搬出地址</span>' : `<b class="late">離搬出地址約 ${d.toFixed(1)} 公里</b>`;
  }
}
async function openPhotos(sid, eid) {
  const st = staffById(sid), e = db.get('events', eid); if (!st || !e) return;
  C.openModal(`${C.modalHead(`${st.name} 的照片`)}<p class="muted">讀取中…</p>`);
  let list = []; try { list = await db.boardPhotos(st.token, eid); } catch (err) { console.warn(err); }
  const grp = k => list.filter(p => p.kind === k);
  const grid = (title, l) => l.length ? `<h4>${title}（${l.length} 張）</h4><div class="ph-grid">${l.map(p => `<a href="${p.data}" target="_blank" rel="noopener"><img src="${p.data}" alt="${title}"><small>${hhmm(p.at)}</small></a>`).join('')}</div>` : '';
  C.openModal(`${C.modalHead(`${st.name} 的照片`)}<p class="muted">${md(e.date)} ${esc(evName(e))}</p>
    ${grid('搬前', grp('before'))}${grid('搬完', grp('after'))}${list.length ? '' : '<p class="muted">沒有照片（照片可能還在上傳）。</p>'}
    <button type="button" class="wide" data-s-job="${eid}">‹ 回這趟工作</button>`);
}
// 記收入：這趟記成完成、收入記一筆（跟行事曆填金額一樣）；轉帳記到銀行戶頭，其他記現金
async function recordIncome(eid, v, source) {
  const e = db.get('events', eid); if (!e || e.done) return;
  const payWay = e.payWay && e.payWay !== 'unpaid' ? e.payWay : 'cash';
  await db.update('events', eid, { done: true, amount: v, payWay, title: /^\s*\$/.test(e.title || '') ? e.title : `$${v} ${e.title || ''}`.trim() });
  await db.add('transactions', { type: 'income', amount: v, category: '搬家', work: true, biz: '公', account: payWay === 'transfer' ? '銀行戶頭' : '現金', date: e.date, time: e.time || '', note: e.title, eventId: eid, source });
  publishSoon(500);
}
// 員工回報收款 → 你確認
async function confirmCash(sid, eid) {
  const st = staffById(sid), e = db.get('events', eid), a = ackOf(st, eid); if (!e || !a.cash || e.done) return;
  const amt = prompt(`${st.name} 回報這趟收 ${money(a.cash)}。確認的金額：`, a.cash); if (amt == null) return;
  const v = Math.round(+amt); if (!(v > 0)) return C.toast('金額不對');
  await recordIncome(eid, v, '員工回報');
  C.toast(`已記帳 ${money(v)}，員工薪水會自動算出來`); openCrew(eid);
}

// ================= 員工頁（下面導覽列「員工」）=================
// 行事曆不放派工資訊；派工、助手回覆、薪水都在這一頁
let jobsFilter = 'todo';
let listDay = '';
let listWeek = '';
let doneOpen = false;
const listDesign = () => {
  const v = String(new URLSearchParams(location.search).get('list') || '').toUpperCase();
  return v === 'A' || v === 'B' || v === 'C' || v === 'D' ? v : '';
};
const JF = [['todo', '還沒派好'], ['all', '接下來全部'], ['done', '這個月做完的']];
const wd = d => { const x = new Date(d + 'T00:00:00'); return `${x.getMonth() + 1}/${x.getDate()}（${WEEK[x.getDay()]}）`; };
const routeOf = e => [e.from, e.to && e.to !== e.from ? e.to : ''].filter(Boolean).join(' → ') || evName(e);
// 這趟還要處理的：還沒派人、還缺人手、派了員工但他還沒看
const needsWork = e => unassigned(e) || missing(e) > 0 || staffList().some(st => (e.crew || []).some(c => c.sid === st.id) && !ackOf(st, e.id).got);
// 一趟工作現在走到哪：每個人打卡最快的那一步
const STEP_TXT = [['end', '已完成'], ['start', '已抵達'], ['depart', '已出發'], ['got', '已收到']];
function statusOf(e) {
  if (e.done) return e.payWay === 'unpaid' ? ['還沒收錢', 'warn'] : ['完成', 'ok'];
  if (unassigned(e)) return ['還沒派人', 'warn'];
  if (missing(e) > 0) return [`缺 ${missing(e)} 人`, 'warn'];
  const people = peopleOf(e);
  for (const [k, t] of STEP_TXT) if (people.some(st => ackOf(st, e.id)[k])) return [t, k === 'got' ? '' : 'ok'];
  return ['', ''];
}
const peopleOf = e => [...(e.crew || []).map(c => staffById(c.sid)).filter(Boolean)];
// 清單的一行：時間 地點　狀態 ／ 誰去（還沒派人：我去、找人）
function jobRow(e, showDate) {
  const [st, cls] = statusOf(e), who = peopleOf(e).map(s => s.name).join('、');
  return `<div class="jr" data-s-job="${e.id}">
    <div class="jr-top"><b>${showDate ? wd(e.date) + ' ' : ''}${e.allDay || !e.time ? '' : e.time + ' '}${esc(routeOf(e))}</b><span class="jr-st ${cls}">${st}</span></div>
    ${unassigned(e) ? `<div class="jr-act"><button type="button" class="sm" data-s-edit="crew" data-eid="${e.id}">派人</button></div>`
      : `<div class="jr-who">${esc(who)}${e.done ? `<span>${money(e.amount)}</span>` : ''}</div>`}</div>`;
}
const AV_BG = ['#1f3864', '#1e8a4c', '#c47b12', '#2f7de1'];
const timeOf = e => e.allDay || !e.time ? '全天' : e.time;
const truckOf = e => e.truck ? `${e.truck} 噸` : '';
const amtOf = e => e.done && +e.amount ? money(e.amount) : (+e.quote ? money(e.quote) : '');
const avLetter = name => String(name || '？').slice(-1);
const mondayOf = d => addDays(d, -((new Date(d + 'T00:00:00').getDay() + 6) % 7));
const svHead = () => `<div class="sv-head"><h2>工作</h2><span class="sv-tools"><button type="button" class="sm" data-s-payroll>💰 薪資</button><button type="button" class="sm" data-s-editor aria-label="管理員工">⚙</button></span></div>`;
function dayWord(date, t) {
  if (date === t) return '今天';
  if (date === addDays(t, 1)) return '明天';
  if (date === addDays(t, -1)) return '昨天';
  return wd(date);
}
function chipOf(e) {
  if (e.done) return e.payWay === 'unpaid' ? ['還沒收錢', 'warn'] : ['已完成', 'ok'];
  if (unassigned(e)) return ['還沒派人', 'warn'];
  if (missing(e) > 0) return ['需要人手', 'warn'];
  const people = peopleOf(e);
  if (people.some(st => ackOf(st, e.id).end) && people.every(st => ackOf(st, e.id).end)) return ['已完成', 'ok'];
  if (people.some(st => ackOf(st, e.id).start)) return ['已抵達', 'ok'];
  if (people.some(st => ackOf(st, e.id).depart)) return ['已出發', ''];
  if (people.some(st => ackOf(st, e.id).got)) return ['已收到', ''];
  return ['', ''];
}
function crewBits(e) {
  const people = peopleOf(e);
  if (!people.length) return '<span class="jl-none">尚未派人</span>';
  return `<span class="jl-avs">${people.map((s, i) => `<i style="background:${AV_BG[i % AV_BG.length]}">${esc(avLetter(s.name))}</i>`).join('')}</span><span class="jl-names">${esc(people.map(s => s.name).join('、'))}</span>`;
}
function upcomingPack() {
  const t = today(), tm = addDays(t, 1);
  const jobs = db.all('events').filter(e => e.type === 'job');
  const byTime = (a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || ''));
  const todayL = jobs.filter(e => e.date === t || (e.date < t && e.date >= addDays(t, -3) && !e.done)).sort(byTime);
  const tmL = jobs.filter(e => e.date === tm).sort(byTime);
  const later = jobs.filter(e => e.date > tm && !e.done).sort(byTime).slice(0, 40);
  return { t, tm, todayL, tmL, later, all: [...todayL, ...tmL, ...later] };
}
function donePack() {
  const t = today(), from = addDays(t, -14);
  const byTime = (a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || ''));
  return db.all('events').filter(e => e.type === 'job' && e.done && e.date >= from && e.date <= t).sort((a, b) => b.date.localeCompare(a.date) || byTime(b, a));
}
function cardA(e, t) {
  const [chip, cls] = chipOf(e), amt = amtOf(e);
  const tone = e.done ? 'done' : (unassigned(e) || missing(e) > 0) ? 'need' : (chip === '已抵達' ? 'go' : '');
  return `<article class="jl-a ${tone}" data-s-job="${e.id}">
    <div class="jl-a-top"><span class="jl-when">${esc(dayWord(e.date, t))}　${esc(timeOf(e))}</span>${amt ? `<b class="jl-amt">${amt}</b>` : ''}</div>
    <h3 class="jl-client">${esc(e.client || '未填客人')}</h3>
    <p class="jl-route">${esc(routeOf(e))}${truckOf(e) ? `<span>${esc(truckOf(e))}</span>` : ''}</p>
    <div class="jl-a-bot"><div class="jl-crew">${crewBits(e)}</div>${chip ? `<span class="jl-chip ${cls}">${esc(chip)}</span>` : ''}</div>
    ${unassigned(e) ? `<button type="button" class="jl-assign" data-s-edit="crew" data-eid="${e.id}">派人</button>` : ''}
  </article>`;
}
function staffViewA() {
  const { t, all } = upcomingPack();
  setTimeout(checkGeo, 0);
  return `<div class="sv jl">${svHead()}
    <div class="jl-a-list">${all.map(e => cardA(e, t)).join('') || '<p class="muted center">接下來沒有工作</p>'}</div>
    <p class="center"><button type="button" class="link jl-link" data-s-jobs="done">看這個月做完的 ›</button></p></div>`;
}
function rowB(e, showDate) {
  const [chip, cls] = chipOf(e);
  const who = peopleOf(e).map(s => s.name).join('、') || '尚未派人';
  return `<div class="jl-b" data-s-job="${e.id}">
    <div class="jl-b-time">${showDate ? `<small>${esc(wd(e.date))}</small>` : ''}<b>${esc(timeOf(e))}</b></div>
    <div class="jl-b-main"><b>${esc(routeOf(e))}</b><small>${esc(who)}${e.client ? '　' + esc(e.client) : ''}</small></div>
    ${chip ? `<span class="jl-chip ${cls}">${esc(chip)}</span>` : ''}
  </div>`;
}
function staffViewB() {
  const { t, tm, todayL, tmL, later } = upcomingPack();
  const done = donePack();
  const block = (key, title, sub, list, showDate, collapsed) => {
    if (!list.length && key !== 'done') return '';
    const inner = `<span>${title}${sub ? `<small>${sub}</small>` : ''}</span><em>${list.length} 筆${key === 'done' ? (collapsed ? '　展開' : '　收合') : ''}</em>`;
    const head = key === 'done'
      ? `<button type="button" class="jl-h ${collapsed ? 'off' : ''}" data-jl-toggle="done">${inner}</button>`
      : `<div class="jl-h">${inner}</div>`;
    const body = collapsed ? '' : `<div class="jl-b-list">${list.map(e => rowB(e, showDate)).join('') || '<p class="muted center">沒有</p>'}</div>`;
    return `<section class="jl-sec">${head}${body}</section>`;
  };
  setTimeout(checkGeo, 0);
  return `<div class="sv jl">${svHead()}
    ${block('today', '今天', wd(t), todayL, false)}
    ${block('tm', '明天', wd(tm), tmL, false)}
    ${block('later', '之後', '', later, true)}
    ${block('done', '已完成', '最近', done, true, !doneOpen)}
  </div>`;
}
function cardC(e) {
  const [chip, cls] = chipOf(e), amt = amtOf(e);
  return `<article class="jl-c" data-s-job="${e.id}">
    <div class="jl-c-top"><b>${esc(timeOf(e))}</b>${chip ? `<span class="jl-chip ${cls}">${esc(chip)}</span>` : ''}${amt ? `<span class="jl-amt">${amt}</span>` : ''}</div>
    <h3>${esc(e.client || '未填客人')}　<small>${esc(routeOf(e))}</small></h3>
    <p>${truckOf(e) ? esc(truckOf(e)) + '　' : ''}${esc(peopleOf(e).map(s => s.name).join('、') || '尚未派人')}</p>
    ${unassigned(e) ? `<button type="button" class="jl-assign" data-s-edit="crew" data-eid="${e.id}">派人</button>` : ''}
  </article>`;
}
function staffViewC() {
  const t = today();
  if (!listWeek) listWeek = mondayOf(t);
  if (!listDay) listDay = t;
  const days = [...Array(7)].map((_, i) => addDays(listWeek, i));
  if (!days.includes(listDay)) listDay = days.includes(t) ? t : days[0];
  const jobs = db.all('events').filter(e => e.type === 'job');
  const on = d => jobs.filter(e => e.date === d).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  const strip = days.map(d => {
    const x = new Date(d + 'T00:00:00'), n = on(d).length, dow = x.getDay();
    const lab = d === t ? '今天' : d === addDays(t, 1) ? '明天' : WEEK[dow];
    return `<button type="button" class="jl-day ${d === listDay ? 'on' : ''} ${d === t ? 'today' : ''} d${dow}" data-jl-day="${d}"><small>${lab}</small><b>${x.getDate()}</b>${n ? `<i>${n}</i>` : '<i class="z"></i>'}</button>`;
  }).join('');
  const list = on(listDay);
  setTimeout(checkGeo, 0);
  return `<div class="sv jl">${svHead()}
    <div class="jl-wnavs">
      <button type="button" class="jl-wnav" data-jl-week="-1">上一週</button>
      <button type="button" class="jl-wnav" data-jl-week="1">下一週</button>
    </div>
    <div class="jl-strip">${strip}</div>
    <p class="jl-c-h">${esc(dayWord(listDay, t))}　${esc(wd(listDay))}　${list.length} 筆</p>
    <div class="jl-c-list">${list.map(cardC).join('') || '<p class="muted center">這天沒有工作</p>'}</div>
  </div>`;
}
function staffViewD() {
  const { t, all } = upcomingPack();
  setTimeout(checkGeo, 0);
  return `<div class="sv jl">${svHead()}
    <div class="jl-d-list">${all.map(e => {
      const who = peopleOf(e).map(s => s.name).join('、') || '尚未派人';
      return `<div class="jl-d" data-s-job="${e.id}"><div class="jl-d-when">${esc(dayWord(e.date, t))}　${esc(timeOf(e))}</div><div class="jl-d-place">${esc(routeOf(e))}</div><div class="jl-d-who">${esc(who)}</div></div>`;
    }).join('') || '<p class="muted center">接下來沒有工作</p>'}</div>
    <p class="center"><button type="button" class="link jl-link" data-s-jobs="done">看這個月做完的 ›</button></p></div>`;
}
export function staffView() {
  const design = listDesign();
  if (jobsFilter !== 'done') {
    if (design === 'A') return staffViewA();
    if (design === 'B') return staffViewB();
    if (design === 'C') return staffViewC();
    if (design === 'D') return staffViewD();
  }
  const t = today(), tm = addDays(t, 1), mon = ym(t);
  const jobs = db.all('events').filter(e => e.type === 'job');
  const byTime = (a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || ''));
  const group = (title, list, showDate) => list.length ? `<p class="jr-h">${title}</p>${list.map(e => jobRow(e, showDate)).join('')}` : '';
  let body;
  if (jobsFilter === 'done') {
    const list = jobs.filter(e => ym(e.date) === mon && (e.done || e.date < t)).sort((a, b) => b.date.localeCompare(a.date) || byTime(b, a));
    body = group(`${+mon.slice(5)} 月做完的`, list, true) || '<p class="muted center">這個月還沒有做完的工作</p>';
  } else {
    const todayL = jobs.filter(e => e.date === t || (e.date < t && e.date >= addDays(t, -3) && !e.done)).sort(byTime);
    const tmL = jobs.filter(e => e.date === tm).sort(byTime);
    const later = jobs.filter(e => e.date > tm && !e.done).sort(byTime).slice(0, 40);
    body = group(`今天 ${wd(t)}`, todayL, false) + group(`明天 ${wd(tm)}`, tmL, false) + group('之後', later, true)
      || '<p class="muted center">接下來沒有工作</p>';
  }
  setTimeout(checkGeo, 0);
  return `<div class="sv">
  <div class="sv-head"><h2>工作</h2><span class="sv-tools"><button type="button" class="sm" data-s-payroll>💰 薪資</button><button type="button" class="sm" data-s-editor aria-label="管理員工">⚙</button></span></div>
  <div class="jr-list">${body}</div>
  <p class="center"><button type="button" class="link" data-s-jobs="${jobsFilter === 'done' ? 'todo' : 'done'}">${jobsFilter === 'done' ? '‹ 回接下來的工作' : '看這個月做完的 ›'}</button></p>
  </div>`;
}
// 點一趟工作：先看乾淨的工作單；修改、換人、薪水收在下面
export function openCrew(id) {
  const e = db.get('events', id); if (!e) return;
  const nav = a => a ? ` <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}" target="_blank" rel="noopener">導航</a>` : '';
  const fl = f => f === '' || f == null ? '' : +f === 0 ? '（電梯）' : `（${f} 樓樓梯）`;
  const fa = fromAddrOf(e), ta = toAddrOf(e), items = itemsOf(e), crew = (e.crew || []).map(c => staffById(c.sid)).filter(Boolean);
  const line = (icon, html) => html ? `<div class="wv-l"><span>${icon}</span><div>${html}</div></div>` : '';
  C.openModal(`${C.modalHead(`${wd(e.date)} ${e.allDay || !e.time ? '全天' : e.time + (e.endTime ? '–' + e.endTime : '')}`)}
    <div class="wv">
    <h3 class="wv-route">${esc(routeOf(e))}</h3>
    ${line('📍', fa ? `搬出：${esc(fa)}${fl(e.fromFloor)}${nav(fa)}` : e.from ? `搬出：${esc(e.from)}${fl(e.fromFloor)}` : '')}
    ${line('📍', ta ? `搬入：${esc(ta)}${fl(e.toFloor)}${nav(ta)}` : e.to ? `搬入：${esc(e.to)}${fl(e.toFloor)}` : '')}
    ${line('📦', items ? esc(items).replace(/\n/g, '、') : '')}
    ${e.staffNote ? `<div class="wv-note">⚠ ${esc(e.staffNote).replace(/\n/g, '<br>')}</div>` : ''}
    ${line('👷', peopleOf(e).length ? esc(peopleOf(e).map(s => s.name).join('、')) : '<b class="late">還沒派人</b>')}
    ${e.done ? line('💰', `實收 ${money(e.amount)}${e.payWay ? '　' + PAYWAY[e.payWay] : ''}`) : ''}
    ${crew.map(st => staffLine(e, st)).join('')}
    <div class="wv-more">
      <button type="button" data-s-edit="order" data-eid="${e.id}">✏️ 修改</button>
      <button type="button" data-s-edit="crew" data-eid="${e.id}">👷 換人</button>
      <button type="button" data-s-edit="pay" data-eid="${e.id}">💰 這趟薪水</button>
    </div></div>`);
  checkGeo();
}
// 修改／換人／薪水：同一張表，只露出要的那一塊
const EDIT_T = { order: '✏️ 修改工作單', crew: '👷 誰去', pay: '💰 這趟薪水' };
function openEdit(id, part) {
  const e = db.get('events', id); if (!e) return;
  C.openModal(`${C.modalHead(EDIT_T[part])}<p class="muted">${wd(e.date)} ${esc(routeOf(e))}</p>
    <div class="edit-${part}">${crewHtml(e)}</div>
    <button type="button" class="wide" data-s-job="${id}">‹ 回工作單</button>`);
  initBox();
}
// 員工在工作單上的一行：走到哪一步、晚到、位置、照片、回報收款
function staffLine(e, st) {
  const a = ackOf(st, e.id), loc = a.loc || {}, ph = a.photos || {}, late = lateMin(e, a.start);
  const step = a.end ? `完成 ${hhmm(a.end)}` : a.start ? `抵達 ${hhmm(a.start)}` : a.depart ? `出發 ${hhmm(a.depart)}` : a.got ? '已收到' : '還沒看';
  const where = loc.start || loc.depart;
  return `<div class="wv-staff"><b>${esc(st.name)}</b><span>${step}${late > 5 ? ` <b class="late">晚 ${late} 分</b>` : ''}</span>
    ${where ? `<a href="${mapLink(where)}" target="_blank" rel="noopener">位置</a>` : ''}
    ${loc.start && fromAddrOf(e) ? `<span data-s-geo="${loc.start.lat},${loc.start.lng}" data-addr="${esc(fromAddrOf(e))}"></span>` : ''}
    ${ph.before || ph.after ? `<button type="button" class="sm" data-s-photos="${st.id}" data-eid="${e.id}">照片 ${(ph.before || 0) + (ph.after || 0)}</button>` : ''}
    ${a.cash && !e.done ? `<button type="button" class="sm primary" data-s-cashok="${st.id}" data-eid="${e.id}">收 ${money(a.cash)}，確認</button>` : ''}
    ${!a.got ? `<button type="button" class="sm" data-s-line="${st.id}" data-eid="${e.id}">傳賴</button>` : ''}</div>`;
}
const evName = e => e.title || [e.route, e.client].filter(Boolean).join(' ');
function exportPayroll() {
  const rows = payrollRows(payMonth), q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['員工', '身份', '日期', '出發', '到達', '收款', '成本', '時薪PT工資', '業績', '抽成人數', '抽成%', '時數', '時薪', '薪水'];
  const body = rows.map(r => [r.st.name, ROLES[r.st.role] || '老闆', r.e.date, r.e.from || '', r.e.to || '', r.P.done ? r.P.amount : '', r.P.cost, r.P.tempCost, r.P.done ? r.P.perf : '', r.com ? r.P.n : '', r.com ? r.c.pct : '', r.com ? '' : r.c.hours, r.com ? '' : r.c.wage, r.c.pay ?? '未完成']);
  const sums = {}; rows.forEach(r => { sums[r.st.name] = (sums[r.st.name] || 0) + (r.c.pay || 0); });
  const csv = '\ufeff' + [head, ...body, [], ['合計'], ...Object.entries(sums).map(([n, v]) => [n, '', '', '', '', '', '', '', '', '', '', '', '', v])].map(r => r.map(q).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `薪資表_${payMonth}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ================= 按鈕 =================
document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-s-editor],[data-s-save],[data-s-line],[data-s-copy],[data-s-open],[data-s-del],[data-s-add],[data-s-rules],[data-s-take],[data-s-lineall],[data-s-payroll],[data-s-pm],[data-s-edit],[data-s-autonote],[data-s-job],[data-s-jobs],[data-s-xls],[data-s-photos],[data-s-cashok],[data-s-as],[data-s-confirm],[data-s-post],[data-s-postmode],[data-jl-day],[data-jl-week],[data-jl-toggle]');
  if (!t || !C) return;
  const d = t.dataset, box = t.closest('.crew'), e = box ? db.get('events', box.dataset.sEid) : null;
  if (d.jlDay) { listDay = d.jlDay; C.render(); }
  else if (d.jlWeek) { const base = listWeek || mondayOf(today()); listWeek = addDays(base, 7 * +d.jlWeek); listDay = listWeek; C.render(); }
  else if (d.jlToggle) { doneOpen = !doneOpen; C.render(); }
  else if (d.sEditor !== undefined) openStaffEditor();
  else if (d.sEdit) openEdit(d.eid, d.sEdit);
  else if (d.sAutonote !== undefined) { const ta = box.querySelector('[data-s-note]'), auto = autoNote(e); if (!auto) return C.toast('沒有可以自動整理的內容'); ta.value = ta.value.trim() && !ta.value.includes(auto) ? ta.value.trim() + '\n' + auto : auto; C.toast('已整理，看一下再按儲存'); }
  else if (d.sTake) { box.querySelector(`[data-s-pick="${d.sTake}"]`).checked = true; await saveCrew(box, true); C.toast(`已派 ${staffById(d.sTake)?.name} 去`); refreshBox(box.dataset.sEid); }
  else if (d.sLineall) { await saveCrew(box, true); sendLine(`📣 有工作需要人手：${md(e.date)}${e.time && !e.allDay ? ' ' + e.time : ''} ${e.from || ''}${e.to && e.to !== e.from ? '→' + e.to : ''}，還缺 ${missing(db.get('events', e.id))} 人。\n可以的人打開自己的工作頁按「我可以」。`); }
  else if (d.sPayroll !== undefined) openPayroll(ym(today()));
  else if (d.sPm) { const [y, m] = payMonth.split('-').map(Number), x = new Date(y, m - 1 + +d.sPm, 1); payMonth = ymd(x).slice(0, 7); if (t.closest('.sv')) C.render(); else openPayroll(payMonth); }
  else if (d.sPhotos) openPhotos(d.sPhotos, d.eid);
  else if (d.sCashok) confirmCash(d.sCashok, d.eid);
  else if (d.sJob) openCrew(d.sJob);
  else if (d.sJobs) { jobsFilter = d.sJobs; C.render(); }
  else if (d.sXls !== undefined) exportPayroll();
  else if (d.sAs) { const box2 = t.closest('.crew'); box2.querySelectorAll(`[data-s-as][data-sid="${d.sid}"]`).forEach(b => b.classList.toggle('on', b === t)); calcBox(box2); }
  else if (d.sConfirm) { const box2 = t.closest('.crew'); const hours = box2.querySelector(`[data-s-hours="${d.sConfirm}"]`); if (hours && hours.value === '') hours.value = hours.placeholder || '0'; await saveCrew(box2, true); C.toast('已把時間和時數寫進這趟工作'); openEdit(box2.dataset.sEid, 'pay'); }
  else if (d.sPost !== undefined) askPostPayroll();
  else if (d.sPostmode) postPayroll(d.sPostmode);
  else if (d.sSave !== undefined) saveCrew(box);
  else if (d.sLine) { const st = staffById(d.sLine); if (st) sendLine(lineText(st, e || db.get('events', d.eid))); }
  else if (d.sCopy) { const st = staffById(d.sCopy); if (st) copy(linkOf(st)); }
  else if (d.sOpen) { const st = staffById(d.sOpen); if (st) { await publish(); window.open(linkOf(st), '_blank'); } }
  else if (d.sDel) {
    const st = staffById(d.sDel);
    if (!st || !confirm(`確定要刪除「${st.name}」嗎？他的員工頁連結會失效（已派的工作紀錄保留）。`)) return;
    await saveStaff(staffList().filter(x => x.id !== st.id));
    try { await db.boardDelete(st.token); } catch { /* 沒有也沒關係 */ }
    openStaffEditor();
  } else if (d.sAdd !== undefined) {
    const name = document.querySelector('#s-new-name').value.trim(), role = document.querySelector('#s-new-role').value;
    if (!name) return C.toast('先打名字');
    const tier = rules().tiers[rules().tiers.length - 1];
    const st = { id: 's' + Date.now().toString(36), name, role, token: newToken(), wage: role === 'temp' ? 200 : 280, ...(role === 'temp' ? {} : { tier: tier.name, pct: tier.pct }) };
    await saveStaff([...staffList(), st]); C.toast(`已新增 ${name}`); openStaffEditor();
  } else if (d.sRules !== undefined) {
    const R = rules();
    const tiers = R.tiers.map((x, i) => ({ name: document.querySelector(`[data-s-tname="${i}"]`).value.trim() || x.name, pct: Math.min(100, Math.max(0, +document.querySelector(`[data-s-tpct="${i}"]`).value || 0)) }));
    // 等級改名：員工身上的等級跟著改
    const ren = Object.fromEntries(R.tiers.map((x, i) => [x.name, tiers[i].name]));
    await db.saveSettings({ payRules: { kmRate: +document.querySelector('[data-s-kmrate]').value || 0, tempHours: +document.querySelector('[data-s-th]').value || 0, photoRequired: document.querySelector('[data-s-photoreq]').checked, tiers }, staff: staffList().map(s => s.tier ? { ...s, tier: ren[s.tier] || s.tier } : s) });
    C.toast('已儲存'); publishSoon(500); openStaffEditor();
  }
});
// 派工區：數字一改、勾選一變就重算薪水
document.addEventListener('input', ev => { const box = ev.target.closest('.crew[data-s-eid]'); if (box) calcBox(box); });
document.addEventListener('blur', ev => {
  const el = ev.target.closest?.('[data-s-in],[data-s-out]');
  if (!el) return;
  const t = normHm(el.value);
  if (el.value.trim() && !t) { el.value = ''; return; }
  if (t) el.value = t;
}, true);
// 員工名單：直接改名字、身份、等級、時薪
document.addEventListener('change', async ev => {
  const row = ev.target.closest('[data-s-row]'); if (!row || !ev.target.dataset.f) return;
  const f = ev.target.dataset.f, v = ev.target.value;
  const list = staffList().map(s => {
    if (s.id !== row.dataset.sRow) return s;
    const n = { ...s, [f]: (f === 'wage' || f === 'pct') ? +v || 0 : v.trim() };
    if (f === 'role') { if (v === 'temp') { delete n.tier; n.wage = n.wage || 200; } else n.tier = n.tier || rules().tiers[rules().tiers.length - 1].name; }
    return n;
  });
  await saveStaff(list);
  if (f === 'role') openStaffEditor(); else C.toast('已儲存');
});
