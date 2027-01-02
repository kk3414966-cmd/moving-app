// 行事曆：照 TimeTree 的操作邏輯
//  月曆：多天行程連成長條、標籤顏色；點日期 → 當天清單；點行程 → 內容；右下「＋」新增
//  週曆、搜尋、新增／編輯表單（標題、全天、開始、結束、重複、標籤、備註）
import * as db from './store.js';
import * as L from './ledger.js';
import { parseLine, unglue, ymd, guessCategory, ACTIVE_BANKS } from './parser.js';
import { isPublished, togglePublish, calDayPanel } from './staff.js';

let C; // 從 app.js 傳進來：openModal, closeModal, toast, render, editTx, state
export const initCalendar = ctx => { C = ctx; };

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + Math.round(+n || 0).toLocaleString('zh-TW');
const moneyTxt = money; // saveEvent 裡 money 是別的意思
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const today = () => ymd(new Date());
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return ymd(x); };
const ymAdd = (ym, n) => { const [y, m] = ym.split('-').map(Number); return ymd(new Date(y, m - 1 + n, 1)).slice(0, 7); };
const fmtDay = d => { const x = new Date(d + 'T00:00:00'); return `${x.getFullYear()}年${x.getMonth() + 1}月${x.getDate()}日（${WEEK[x.getDay()]}）`; };
const REPEAT = { '': '無重複', daily: '每天', weekly: '每週', monthly: '每月', yearly: '每年' };

export const evTitle = e => e.title || [e.codeRaw && e.codeRaw + '.', e.route, e.client].filter(Boolean).join(' ');
export const txLabel = t => `${t.type === 'income' ? '+' : t.type === 'expense' ? '-' : '⇄'}${Math.round(t.amount).toLocaleString('zh-TW')} ${t.note || t.category}`;
const isLate = e => e.type === 'job' && !e.done && e.date < today();
const colorOf = e => L.labelOf(L.eventLabel(e)).color;
const txColor = t => L.labelOf(L.txLabelId(t)).color;
// ---- 時間：12／24 小時制（存在設定 timeFormat，電腦手機同步）----
const is12 = () => db.settings().timeFormat === '12';
const pad = n => String(n).padStart(2, '0');
const fmtTime = t => { if (!t) return ''; if (!is12()) return t; const [h, m] = t.split(':').map(Number); return `${h < 12 ? '上午' : '下午'} ${h % 12 || 12}:${pad(m)}`; };
const tfLabel = () => `時間顯示：${is12() ? '12' : '24'} 小時制（點一下切換）`;
// 開始時間往後一小時（跨過午夜就算隔天），結束時間沒特別設定就用這個
const plusHour = (date, t) => { const [h, m] = t.split(':').map(Number); const d = new Date(`${date}T${pad(h)}:${pad(m)}:00`); d.setHours(d.getHours() + 1); return { date: ymd(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
const endTimeOf = e => e.endTime || (e.time ? plusHour(e.date, e.time).time : '');
const defaultStart = date => date === today() ? `${pad(Math.min(new Date().getHours() + 1, 23))}:00` : '10:00';
const timeText = e => e.allDay || !e.time ? '全天' : `${fmtTime(e.time)} - ${fmtTime(endTimeOf(e))}`;

// 行事曆上要畫的東西，照上面的切換：
//  行程（預設）＝所有行程，收支不一筆一筆列，每天底下一行合計
//  工作＝只有搬家工作；收支＝只列收入、支出（不放行程）
const SHOWS = [['plan', '行程'], ['work', '只看工作'], ['money', '只看收支']];
const show = () => C.state.calShow || (() => { try { return localStorage.calShow; } catch { } })() || 'plan';
const evItem = e => ({ kind: 'ev', id: e.id, rec: e, multi: (e.endDate && e.endDate > e.date) || false, bar: e.allDay || !e.time || (e.endDate && e.endDate > e.date) });
function items() {
  const s = show();
  if (s === 'money') return db.all('transactions').map(t => ({ kind: 'tx', id: t.id, rec: t, multi: false, bar: false }));
  return db.all('events').filter(e => s !== 'work' || e.type === 'job').map(evItem);
}
const coversItem = (it, d) => it.kind === 'tx' ? it.rec.date === d : L.covers(it.rec, d);
// 每天的收入、支出合計（收支模式不用，因為每一筆都列出來了）
function daySums(from, to) {
  const m = {};
  for (const t of db.all('transactions')) {
    if (t.date < from || t.date > to || !L.countsInStats(t)) continue;
    const o = m[t.date] ||= { inc: 0, exp: 0 };
    if (t.type === 'income') o.inc += +t.amount || 0; else o.exp += +t.amount || 0;
  }
  return m;
}
const short = n => n >= 10000 ? `${Math.round(n / 1000) / 10}萬` : Math.round(n).toLocaleString('zh-TW');
const sumHtml = o => !o || (!o.inc && !o.exp) ? '' :
  `<span class="tt-sum">${o.inc ? `<b class="g">+${short(o.inc)}</b>` : ''}${o.exp ? `<b class="r">−${short(o.exp)}</b>` : ''}</span>`;

// ================= 月曆 =================
let LANES = 4;
export function calView() {
  const wide = window.innerWidth >= 900;
  LANES = wide ? 6 : 4;
  const TOP = wide ? 24 : 20, STEP = wide ? 19 : 15;
  const st = C.state;
  if (st.calMode === 'week') return weekView();
  const ym = st.calYm, [y, m] = ym.split('-').map(Number);
  const first = ymd(new Date(y, m - 1, 1)), lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const start = addDays(first, -lead), weeks = Math.ceil((lead + new Date(y, m, 0).getDate()) / 7);
  db.ensureRange(start, addDays(start, weeks * 7 - 1)); // 翻到舊月份才去讀那幾個月
  const all = items();
  const sums = show() === 'money' ? {} : daySums(start, addDays(start, weeks * 7 - 1));
  let html = '';
  for (let w = 0; w < weeks; w++) {
    const days = [...Array(7)].map((_, i) => addDays(start, w * 7 + i));
    // 這一週每筆的連續區段
    const segs = [];
    for (const it of all) {
      if (it.kind === 'tx' && (it.rec.date < days[0] || it.rec.date > days[6])) continue;
      if (it.kind === 'ev' && !it.rec.repeat && (it.rec.date > days[6] || (it.rec.endDate || it.rec.date) < days[0])) continue;
      let s = -1;
      for (let i = 0; i <= 7; i++) {
        const on = i < 7 && coversItem(it, days[i]);
        if (on && s < 0) s = i;
        if (!on && s >= 0) { segs.push({ it, s, e: i - 1, cont: it.kind === 'ev' && days[s] > it.rec.date && !it.rec.repeat }); s = -1; }
      }
    }
    // 連續好幾天、同名稱同標籤的全天行程（例如 11/9～12 老婆上課）連成一條
    const groups = {};
    for (const sg of segs) {
      if (sg.it.kind !== 'ev' || !sg.it.bar) continue;
      const k = `${evTitle(sg.it.rec)}|${L.eventLabel(sg.it.rec)}`;
      (groups[k] ||= []).push(sg);
    }
    for (const list of Object.values(groups)) {
      list.sort((a, b) => a.s - b.s);
      for (let i = 1; i < list.length; i++) {
        const prev = list.findLast((x, j) => j < i && !x.gone);
        if (prev && list[i].s <= prev.e + 1) { prev.e = Math.max(prev.e, list[i].e); list[i].gone = true; }
      }
    }
    for (let i = segs.length - 1; i >= 0; i--) if (segs[i].gone) segs.splice(i, 1);
    segs.sort((a, b) => (b.e - b.s) - (a.e - a.s) || (b.it.bar - a.it.bar) || (a.it.kind === 'tx') - (b.it.kind === 'tx') || (a.it.rec.time || '').localeCompare(b.it.rec.time || '') || a.s - b.s);
    const used = [...Array(7)].map(() => []), hidden = Array(7).fill(0);
    for (const sg of segs) {
      let lane = 0;
      while ([...Array(sg.e - sg.s + 1)].some((_, k) => used[sg.s + k][lane])) lane++;
      for (let k = sg.s; k <= sg.e; k++) used[k][lane] = true;
      sg.lane = lane;
      if (lane >= LANES - 1) for (let k = sg.s; k <= sg.e; k++) hidden[k]++;
    }
    // 某天有超過的，最後一格改成「+N」
    const bars = segs.filter(sg => sg.lane < LANES - 1 || (sg.lane === LANES - 1 && [...Array(sg.e - sg.s + 1)].every((_, k) => hidden[sg.s + k] <= 1)));
    const cells = days.map((d, i) => {
      const other = +d.slice(5, 7) !== m, dow = new Date(d + 'T00:00:00').getDay();
      const more = hidden[i] > 1 ? `<span class="tt-more">+${hidden[i]}</span>` : '';
      return `<div class="tc ${other ? 'other' : ''} ${d === today() ? 'today' : ''} ${d === st.selDay ? 'sel' : ''} d${dow}" data-day="${d}"><span class="dn">${+d.slice(8)}</span>${more}${sumHtml(sums[d])}</div>`;
    }).join('');
    const segHtml = bars.map(sg => {
      const r = sg.it.rec, left = `calc(${sg.s} * 100% / 7 + 1px)`, width = `calc(${sg.e - sg.s + 1} * 100% / 7 - 2px)`, top = TOP + sg.lane * STEP;
      // 全天：整條色塊；有時間：用標籤顏色的文字（跟 TimeTree 一樣）
      if (sg.it.kind === 'tx') return `<div class="seg txt" style="left:${left};width:${width};top:${top}px;color:${txColor(r)}">${esc(txLabel(r))}</div>`;
      const c = colorOf(r), late = isLate(r) ? 'late' : '';
      return sg.it.bar
        ? `<div class="seg bar ${late}" data-evid="${r.id}" style="left:${left};width:${width};top:${top}px;background:${c}">${esc(evTitle(r))}</div>`
        : `<div class="seg txt ${late}" data-evid="${r.id}" style="left:${left};width:${width};top:${top}px;color:${c}">${esc(evTitle(r))}</div>`;
    }).join('');
    html += `<div class="tweek">${cells}<div class="tsegs">${segHtml}</div></div>`;
  }
  return `${head(`${y}年${m}月`)}
    <div class="twk">${['一', '二', '三', '四', '五', '六', '日'].map((w, i) => `<div class="${i === 5 ? 'sat' : i === 6 ? 'sun' : ''}">${w}</div>`).join('')}</div>
    <div id="calgrid" class="tmonth">${html}</div>${calDayPanel(st.selDay || today())}${fab()}`;
}

const head = title => `<div class="cal-head"><h2>${title}</h2>
  <div class="cal-tools"><button data-c-search aria-label="搜尋">🔍</button><button data-c-today>今天</button>
  <button data-c-prev aria-label="上一個">‹</button><button data-c-next aria-label="下一個">›</button>
  <span class="seg-toggle"><button data-c-mode="month" class="${C.state.calMode !== 'week' ? 'on' : ''}">月</button><button data-c-mode="week" class="${C.state.calMode === 'week' ? 'on' : ''}">週</button></span></div></div>
  <div class="cal-show">${SHOWS.map(([k, t]) => `<button data-c-show="${k}" class="${show() === k ? 'on' : ''}">${t}</button>`).join('')}
    <button type="button" data-s-payroll>💰 薪資</button><button type="button" data-s-editor>⚙ 員工</button>
    ${show() === 'money' ? '' : '<span class="muted">每天右下：<b class="g">+收入</b> <b class="r">−支出</b></span>'}</div>`;
const fab = () => `<button class="fab" data-c-new aria-label="新增行程">＋</button>`;

// ================= 週曆 =================
function weekView() {
  const st = C.state, base = st.selDay || today(), dow = (new Date(base + 'T00:00:00').getDay() + 6) % 7;
  const mon = addDays(base, -dow + (st.weekOff || 0) * 7), days = [...Array(7)].map((_, i) => addDays(mon, i));
  db.ensureRange(mon, days[6]);
  const all = items();
  const sums = show() === 'money' ? {} : daySums(mon, days[6]);
  const rows = days.map(d => {
    const list = all.filter(it => coversItem(it, d)).sort((a, b) => (b.bar - a.bar) || (a.kind === 'tx') - (b.kind === 'tx') || (a.rec.time || '').localeCompare(b.rec.time || ''));
    const x = new Date(d + 'T00:00:00');
    return `<div class="wrow ${d === today() ? 'today' : ''}" data-day="${d}">
      <div class="wdate d${x.getDay()}"><b>${x.getDate()}</b><small>${WEEK[x.getDay()]}</small>${sumHtml(sums[d])}</div>
      <div class="wlist">${list.map(it => it.kind === 'tx'
        ? `<div class="wi" data-c-tx="${it.id}"><i style="background:${txColor(it.rec)}"></i><span class="wt">${fmtTime(it.rec.time)}</span><span style="color:${txColor(it.rec)}">${esc(txLabel(it.rec))}</span></div>`
        : `<div class="wi ${isLate(it.rec) ? 'late' : ''}" data-c-ev="${it.id}"><i style="background:${colorOf(it.rec)}"></i><span class="wt">${timeText(it.rec)}</span>${esc(evTitle(it.rec))}</div>`).join('') || '<span class="muted">　</span>'}</div></div>`;
  }).join('');
  const t = `${+mon.slice(5, 7)}月${+mon.slice(8)}日 – ${+days[6].slice(5, 7)}月${+days[6].slice(8)}日`;
  return `${head(t)}<div id="calgrid" class="tweekview">${rows}</div>${calDayPanel(st.selDay || today())}${fab()}`;
}

// ================= 當天清單 =================
// 分成三段：行程、收入、支出（＋繳卡費）。收支可以「多選」一次改分類、公私
let pick = null; // 多選中：勾了哪些收支的 id
const txInner = t => `<span class="tt-time">${fmtTime(t.time)}</span><span class="bar" style="background:${txColor(t)}"></span>
  <span class="tt-title">${t.eventId ? '🚚 ' : ''}${esc(txLabel(t))}<small>${esc(t.category)}｜${esc(t.account || t.to || '')}${t.type === 'transfer' ? '' : t.biz === '公' ? '｜公帳' : '｜私帳'}</small></span>`;
const txRow = t => pick
  ? `<label class="trow pick"><input type="checkbox" data-c-pick="${t.id}" ${pick.has(t.id) ? 'checked' : ''}>${txInner(t)}</label>`
  : `<div class="trow" data-c-tx="${t.id}">${txInner(t)}</div>`;
// 還沒做的工作，右邊一顆「🙋」：按了就發布到員工頁（需要人手）；已發布的顯示「🙋 已發布」，再按取消
const pubBtn = e => e.type !== 'job' || e.done || e.date < today() ? ''
  : `<button type="button" class="pub-btn ${isPublished(e) ? 'on' : ''}" data-c-pub="${e.id}" aria-label="發布到員工頁">${isPublished(e) ? '🙋 已發布' : '🙋'}</button>`;
// 點行程：照 TimeTree 直接進修改（派工在「員工」頁）
export function openItem(id) { openForm(id); }
export function openDay(date, keepPick) {
  if (!keepPick) pick = null;
  C.state.selDay = date;
  const evs = db.all('events').filter(e => L.covers(e, date)).map(evItem).sort((a, b) => (b.bar - a.bar) || (a.rec.time || '').localeCompare(b.rec.time || ''));
  const txs = L.txsOn(date), tot = l => l.reduce((a, t) => a + (+t.amount || 0), 0);
  const inc = txs.filter(t => t.type === 'income'), exp = txs.filter(t => t.type === 'expense' && L.countsAsExpense(t)), trf = txs.filter(t => t.type === 'transfer' || t.category === '還本金' || t.category === '轉帳－繳卡費' || t.repayRole === 'principal');
  const info = L.dayInfo(date);
  const sec = (title, list, right) => list.length ? `<h4 class="day-sec">${title}${right}</h4>${list.map(txRow).join('')}` : '';
  C.openModal(`<div class="sheet-head"><h3>${fmtDay(date)}</h3><button data-close>✕</button></div>
    <h4 class="day-sec">行程</h4>
    ${evs.map(({ rec: e }) => `<div class="trow ${isLate(e) ? 'late' : ''}" data-c-ev="${e.id}">
      <span class="tt-time">${timeText(e).replace(' - ', '<br>')}</span><span class="bar" style="background:${colorOf(e)}"></span>
      <span class="tt-title">${esc(evTitle(e))}${e.type === 'job' || e.done ? `<small>${e.done ? '實收 ' + money(e.amount) : isLate(e) ? '還沒記收入' : '未完成'}</small>` : ''}</span>${pubBtn(e)}</div>`).join('') || '<p class="muted center">沒有行程</p>'}
    ${sec('收入', inc, ` <b class="g">+${money(tot(inc))}</b>`)}
    ${sec('支出', exp, ` <b class="r">−${money(tot(exp))}</b>`)}
    ${sec('繳卡費', trf, '')}
    ${info.workIncome || info.workCost ? `<p class="muted">工作收入 ${money(info.workIncome)}｜成本 ${money(info.workCost)}｜淨賺 <b>${money(info.net)}</b></p>` : ''}
    ${inc.length + exp.length < 2 ? '' : pick
      ? `<div class="pick-bar"><span>已勾 <b id="pick-n">${pick.size}</b> 筆</span><button class="primary" data-c-bulk="day">一起改分類／公私</button><button data-c-pickon="off">取消</button></div>`
      : '<button class="wide" data-c-pickon="on">☑ 勾選好幾筆收支，一起改</button>'}
    <button class="primary wide" data-c-new="${date}">＋ 新增</button>`);
}

// ---- 分類按鈕：分「工作」「個人」兩組，常用的在前面 ----
function catGrid(kind, cur, attr, extra = '') {
  const g = L.categoryGroups(kind);
  const loan = g.loan || [];
  if (cur && ![...g.work, ...g.personal, ...loan].some(c => c.name === cur)) g.personal.unshift({ name: cur });
  const chips = l => l.map(c => `<button type="button" class="cc ${c.name === cur ? 'on' : ''}" ${attr(c.name)}>${esc(c.name)}</button>`).join('');
  return `<div class="cat-grid"><small>工作</small><div class="chips">${chips(g.work)}</div>
    <small>個人</small><div class="chips">${chips(g.personal)}${extra}</div>
    ${loan.length ? `<small>借款與轉帳 <em class="new-tag">新加的</em></small><div class="chips">${chips(loan)}</div>` : ''}</div>`;
}

// ---- 一次改好幾筆收支 ----
let bulk = null; // { list, back, category, biz }
function openBulk(ids, back) {
  const list = ids.map(id => db.get('transactions', id)).filter(Boolean);
  if (!list.length) return C.toast('先勾要改的收支');
  bulk = { list, back, category: '', biz: '' };
  drawBulk();
}
function drawBulk() {
  const { list, category, biz } = bulk, kinds = [...new Set(list.map(t => t.type))];
  const k = kinds.length === 1 && kinds[0] !== 'transfer' ? kinds[0] : null;
  C.openModal(`<div class="sheet-head"><button data-c-bulkset="back">‹ 返回</button><b>一起改 ${list.length} 筆</b><button class="primary" data-c-bulkok>套用</button></div>
    <p class="muted">${list.slice(0, 8).map(t => esc(txLabel(t))).join('、')}${list.length > 8 ? '…' : ''}</p>
    ${k ? `<h4>分類 <small class="muted">沒選＝分類不變</small></h4>${catGrid(k, category, n => `data-c-bulkset="cat|${esc(n)}"`)}`
      : '<p class="muted">收入和支出混在一起，只能改公私。</p>'}
    <h4>公私 <small class="muted">沒選＝照分類自動算</small></h4>
    <div class="seg-pick">${[['公', '公帳（工作）'], ['私', '私帳（自己）']].map(([v, t]) => `<button type="button" class="sp-btn ${biz === v ? 'on' : ''}" data-c-bulkset="biz|${v}">${t}</button>`).join('')}</div>`);
}
async function bulkClick(d) {
  if (d.cBulkset === 'back') { const b = bulk.back; bulk = null; return b(); }
  if (d.cBulkset) {
    const [what, v] = d.cBulkset.split('|');
    bulk[what === 'cat' ? 'category' : 'biz'] = bulk[what === 'cat' ? 'category' : 'biz'] === v ? '' : v;
    return drawBulk();
  }
  // 套用
  const { list, category, biz, back } = bulk;
  if (!category && !biz) return C.toast('先選分類或公私');
  await L.bulkEdit(list, { category, biz });
  bulk = null; pick = null;
  C.toast(`已改好 ${list.length} 筆`); C.render(); back();
}

// ================= 行程內容 =================
export function openEvent(id) {
  const e = db.get('events', id); if (!e) return;
  const code = L.codes(), lb = L.labelOf(L.eventLabel(e));
  const range = e.endDate && e.endDate > e.date ? `${fmtDay(e.date)}${e.time ? ' ' + fmtTime(e.time) : ''}<br>～ ${fmtDay(e.endDate)}${e.endTime ? ' ' + fmtTime(e.endTime) : ''}` : `${fmtDay(e.date)}<br>${timeText(e)}`;
  C.openModal(`<div class="sheet-head"><button data-day="${e.date}">‹ 當天</button><button data-close>✕</button></div>
    <div class="ev-label" style="background:${lb.color}"></div>
    <h3 class="ev-title">${esc(evTitle(e))}</h3>
    <p class="ev-when">${range}</p>
    <div class="ev-meta"><span><i style="background:${lb.color}"></i>${esc(lb.name)}</span>${e.repeat ? `<span>🔁 ${REPEAT[e.repeat] || e.repeat}</span>` : ''}</div>
    ${e.type === 'job' ? `<p class="muted">${e.truck} 噸｜${(e.services || []).map(s => esc(code[s] || s)).join('、')}${e.from ? `｜${esc(e.from)}→${esc(e.to)}` : ''}${e.fromFloor !== '' && e.fromFloor != null ? `｜樓層 ${esc(e.fromFloor)}→${esc(e.toFloor)}` : ''}${e.contact ? '｜' + esc(e.contact) : ''}</p>
      <label class="lead-pick">客源 <select data-lead="${e.id}">${L.leadOptions(e.lead)}</select></label>
      ${e.done ? `<p><span class="tag ok">實收 ${money(e.amount)}</span></p><button type="button" class="wide" data-c-undone="${e.id}">取消完成</button>` : `<div class="row ${isLate(e) ? 'late' : ''}"><input type="number" inputmode="numeric" placeholder="實收金額" data-amt="${e.id}"><button class="primary" data-c-done="${e.id}">完成</button></div>`}` : ''}
    ${e.note ? `<div class="note">${esc(e.note)}</div>` : ''}
    <div class="row"><button class="primary" data-c-edit="${e.id}">編輯</button><button data-c-dup="${e.id}">複製行程</button><button data-c-copy="${e.id}">複製文字</button><button class="danger" data-c-del="${e.id}">刪除</button></div>`);
}

async function markDone(id) {
  const amt = +document.querySelector(`[data-amt="${id}"]`).value;
  if (!amt) return C.toast('請輸入實收金額');
  await L.completeJob(id, amt);
  C.toast('已標記完成'); openEvent(id); C.render();
}
async function undoDone(id) {
  const j = db.get('events', id); if (!j?.done) return;
  if (!confirm(L.undoDonePrompt(j))) return;
  const r = await L.undoJobDone(id);
  if (!r.ok) return;
  C.toast(r.payrollWarned ? '已取消完成。這個月薪水已記入帳本，請再核對薪資表' : '已取消完成，收入已拿掉');
  C.render();
  if (document.querySelector('#evform')) openForm(id);
  else openEvent(id);
}

// 標題最前面的金額（$5000、舊暗碼 9-5）：跟「實收金額」欄位是同一個東西，改哪邊都一樣
const AMT_HEAD = /^\s*(?:\+?\s*\$\s*([\d,]+)|\d+[-_]\d+(?!\d)(?=\s))\s*/;
const stripAmt = s => String(s || '').replace(AMT_HEAD, '');
const headAmt = s => { const m = String(s || '').match(AMT_HEAD); return m && m[1] ? +m[1].replace(/,/g, '') : 0; };

// ================= 新增／修改畫面（行程、支出、收入、繳卡費都用這一個）=================
// 最上面四顆按鈕切換；行程才有的（全天、結束、重複、客源、標籤）和記帳才有的（金額、分類、付款、公私）照選的顯示
const KINDS = [['event', '行程'], ['expense', '支出'], ['income', '收入'], ['transfer', '繳卡費'], ['repay', '還款']];
export function openForm(id, date, copyFrom, txId) {
  const tx0 = txId ? db.get('transactions', txId) : null;
  if (txId && !tx0) return;
  const src = id ? db.get('events', id) : copyFrom ? (o => ({ ...o, done: false, amount: 0, title: stripAmt(o.title) }))(db.get('events', copyFrom)) : null; // 複製：不帶金額，才不會多記一次收入
  const e = src || (tx0 ? { title: tx0.memo || tx0.note || tx0.category || '', date: tx0.date, time: tx0.time || '', note: tx0.memo || '' }
    : { title: '', date: date || C.state.selDay || today(), allDay: false, time: '', endTime: '', label: L.autoLabels().note, repeat: '', note: '' });
  const repayTxs = tx0?.repayId ? db.all('transactions').filter(t => t.repayId === tx0.repayId) : [];
  const repayAmt = repayTxs.length ? repayTxs.reduce((s, t) => s + (+t.amount || 0), 0) : 0;
  const kind0 = tx0?.repayId || tx0?.loanId ? 'repay' : tx0 ? tx0.type : 'event';
  const curLabel = +L.eventLabel(e);
  const allDay = !tx0 && (e.allDay || !e.time);
  const startT = e.time || defaultStart(e.date);
  // 結束：有設定就用設定的，沒設定就是開始往後一小時
  // 多天行程（全天的也一樣）：結束日期要帶原本的，不然一按保存就縮回一天、其他天的行程就不見了
  const multiDay = !!(e.endDate && e.endDate > e.date);
  const endO = e.time && e.endTime ? { date: e.endDate || e.date, time: e.endTime }
    : multiDay ? { date: e.endDate, time: e.endTime || plusHour(e.date, startT).time } : plusHour(e.date, startT);
  let endTouched = !!(e.time && e.endTime) || multiDay, timeTouched = !tx0 || !!tx0.time, bizTouched = false;
  // 淘汰的卡（玉山）不放進選單，除非這筆本來就是那張卡
  const accs = db.all('accounts').map(a => a.name).filter(n => !L.isCard(n) || ACTIVE_BANKS.includes(n) || n === tx0?.account || n === tx0?.to);
  const opt = (list, v) => list.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const job = tx0?.eventId && db.get('events', tx0.eventId);
  const editing = id || txId;
  C.openModal(`<form id="evform" data-id="${id || ''}" data-tx="${txId || ''}">
    <div class="sheet-head"><button type="button" data-close>取消</button><b>${editing ? '修改' : '新增'}</b><button type="submit" class="primary">保存</button></div>
    <div class="seg-pick ${id ? 'hide' : ''}">${KINDS.map(([v, t]) => `<label class="sp sp-${v}"><input type="radio" name="kind" value="${v}" ${kind0 === v ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>
    <label class="amt-big mo"><span>$</span><input name="amount" type="number" inputmode="numeric" value="${tx0 ? esc(repayAmt || tx0.amount) : ''}" placeholder="0"></label>
    <textarea name="title" class="f-title" rows="1" enterkeyhint="enter" autocomplete="off">${esc(e.title)}</textarea>
    <div class="f-row col rp hide"><span>還哪一筆借款</span>
      <div class="chips" id="loan-pick">${L.sortLoansByRate().map(ln => `<button type="button" class="cc ${ln.id === (tx0?.loanId || '') ? 'on' : ''}" data-loan="${ln.id}">${esc(ln.name)}</button>`).join('') || '<p class="muted">還沒有借款，先到統計 → 借款新增。</p>'}</div>
      <input type="hidden" name="loanId" value="${esc(tx0?.loanId || '')}"></div>
    <div class="rp-split hide" id="rp-split"></div>
    <div class="f-row ev amt-ev"><span>實收金額</span><div><b>$</b><input name="evAmt" type="number" inputmode="numeric" min="0" placeholder="做完再填" value="${src ? (src.done && +src.amount) || headAmt(src.title) || '' : ''}"></div></div>
    ${job ? `<button type="button" class="link-card mo" data-ev="${job.id}">🚚 這筆是工作「${esc(evTitle(job))}」的收入 › 打開行程</button>` : ''}
    <div class="f-row ev"><span>全天</span><label class="switch"><input type="checkbox" name="allDay" ${allDay ? 'checked' : ''}><i></i></label></div>
    <div class="f-row"><span id="start-l">開始</span><div><input type="date" name="date" value="${e.date}"><span class="tp tm" data-tp="time" data-v="${startT}"></span></div></div>
    <div class="f-row ev"><span>結束</span><div><input type="date" name="endDate" value="${endO.date}"><span class="tp tm" data-tp="endTime" data-v="${endO.time}"></span></div></div>
    <div class="f-row tm"><span>時制</span><div><button type="button" class="link" data-c-tf>${tfLabel()}</button></div></div>
    <div class="f-row ev"><span>重複</span><select name="repeat">${Object.entries(REPEAT).map(([v, t]) => `<option value="${v}" ${(e.repeat || '') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="f-row ev"><span>客源</span><select name="lead">${L.leadOptions(e.lead)}</select></div>
    <div class="f-row col ev"><span class="row-between">標籤<button type="button" class="link" data-c-labels>✎ 編輯標籤</button></span><div class="labels">${L.labels().map(l => `<label class="lb"><input type="radio" name="label" value="${l.id}" ${curLabel === l.id ? 'checked' : ''}><i style="background:${l.color}"></i>${esc(l.name || '　')}</label>`).join('')}</div></div>
    <div class="f-row col ei"><span>分類 <small class="muted" id="cat-guess"></small></span><input type="hidden" name="category"><div id="cat-box"></div></div>
    <div class="add-row hide" id="newcat"><input id="newcat-name" placeholder="新分類的名稱，例如：淘寶"><button type="button" class="primary" id="newcat-ok">加入</button></div>
    <div class="f-row ei"><span>公私</span><div class="seg-pick">${[['公', '公帳（工作）'], ['私', '私帳（自己）']].map(([v, t]) => `<label class="sp sp-biz"><input type="radio" name="biz" value="${v}" ${(tx0?.biz || '私') === v ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div></div>
    ${tx0 ? `<div class="sync hide" id="sync">
      <label class="check"><input type="checkbox" name="syncAll" checked> 名稱有「<input name="syncKey" class="inline" value="${esc((tx0.note || '').split(/[\s*]/)[0])}">」的${tx0.type === 'income' ? '收入' : '消費'}還有 <b id="sync-n">0</b> 筆，一起改成「<b id="sync-to"></b>」</label>
      <label class="check"><input type="checkbox" name="syncRule" checked> 以後抓到這種${tx0.type === 'income' ? '收入' : '消費'}，自動用這個分類和公私</label></div>` : ''}
    <div class="f-row mo"><span id="acc-l">付款</span><select name="account">${opt(accs, tx0 ? (tx0.type === 'transfer' ? tx0.to : tx0.account || '現金') : (L.isCard(db.settings().defaultAccount) ? db.settings().defaultAccount : '現金'))}</select></div>
    <div class="f-row col"><span>備註</span><textarea name="note" rows="4" placeholder="備註">${esc(e.note || '')}</textarea></div>
    <p class="muted ev">做完填「實收金額」按保存，就會記收入，行程會留在行事曆上。（在標題最前面打 $3000 也一樣）</p>
    ${id && src?.type === 'job' && src.done ? `<button type="button" class="wide" data-c-undone="${id}">取消完成</button>` : ''}
    ${id ? `<div class="row ev"><button type="button" data-c-dup="${id}">複製行程</button><button type="button" data-c-copy="${id}">複製文字</button></div>` : ''}
    ${id ? `<button type="button" class="danger wide" data-c-del="${id}">刪除這筆</button>` : txId ? '<button type="button" class="danger wide" data-tx-del>刪除這筆</button>' : ''}
  </form>`);
  const f = document.querySelector('#evform');
  const kind = () => f.kind.value;
  // 分類跟著支出／收入換；切過去再切回來，原本選的分類還在
  const catByKind = tx0 ? { [tx0.type === 'income' ? 'income' : 'expense']: tx0.category } : {};
  // 分類用按鈕選（分工作／個人，常用的在前面）；選了分類，公私自動跟著分類的設定
  const kk = () => kind() === 'income' ? 'income' : 'expense';
  const fillCats = () => {
    const k = kk(), cur = catByKind[k] || (k === 'income' ? '其他收入' : '其他支出');
    f.category.value = cur;
    f.querySelector('#cat-box').innerHTML = catGrid(k, cur, n => `data-cat="${esc(n)}"`, '<button type="button" class="cc add" data-cat="__new">＋ 新增分類</button>');
  };
  let catTouched = !!tx0; // 修改舊的帳，或自己點過分類 → 不再自動猜
  const setBiz = v => { const r = f.querySelector(`[name=biz][value="${v}"]`); if (r) r.checked = true; };
  const pickCat = (name, auto) => {
    if (name === '__new') { nc.classList.remove('hide'); ncName.focus(); return; }
    catByKind[kk()] = name; fillCats();
    f.querySelector('#cat-guess').textContent = auto ? `（照「${auto}」自動選的）` : '';
    if (!bizTouched) setBiz(L.bizFor({ type: kk(), category: name, work: L.catOf(name)?.work }, f.date.value) || '私');
    showSync();
  };
  // 打「買了什麼」時自動猜分類：先看記住的店名規則，再看分類的關鍵字
  const guess = () => {
    if (catTouched || !['expense', 'income'].includes(kind())) return;
    const text = f.title.value.trim(); if (!text) return;
    const r = L.ruleOf(text);
    if (r && L.catOf(r.category)) { pickCat(r.category, text); if (r.biz && !bizTouched) setBiz(r.biz); return; }
    const c = guessCategory(text, kk(), L.categories());
    if (c && !/^其他/.test(c.name) && c.name !== f.category.value) pickCat(c.name, c.keywords.find(w => w && text.toLowerCase().includes(w.toLowerCase())) || text);
  };
  const sync = () => {
    const k = kind(), isEv = k === 'event';
    f.querySelectorAll('.ev').forEach(x => x.classList.toggle('hide', !isEv));
    f.querySelectorAll('.mo').forEach(x => x.classList.toggle('hide', isEv));
    f.querySelectorAll('.ei').forEach(x => x.classList.toggle('hide', isEv || k === 'transfer' || k === 'repay'));
    f.querySelectorAll('.rp').forEach(x => x.classList.toggle('hide', k !== 'repay'));
    f.querySelector('#rp-split')?.classList.toggle('hide', k !== 'repay');
    f.querySelectorAll('.tm').forEach(t => t.classList.toggle('hide', isEv && f.allDay.checked));
    if (isEv || k === 'transfer' || k === 'repay') f.querySelector('#newcat').classList.add('hide');
    f.querySelector('#start-l').textContent = isEv ? '開始' : '日期';
    f.querySelector('#acc-l').textContent = k === 'transfer' ? '繳哪張卡' : k === 'repay' ? '從哪裡付' : '付款';
    f.title.placeholder = isEv ? '行程標題（必填）' : k === 'transfer' ? '例：繳台新' : k === 'repay' ? '例：土地借款 1 月還款' : '買了什麼（例：零食、加油）';
    if (k === 'repay') fillSplit();
  };
  const fillSplit = () => {
    const box = f.querySelector('#rp-split'); if (!box) return;
    const loan = db.get('loans', f.loanId.value);
    const amt = +f.amount.value || 0;
    if (!loan) { box.innerHTML = '<p class="muted">先選一筆借款，會自動拆利息和本金。</p>'; return; }
    let rem = L.loanRemaining(loan);
    if (tx0?.repayId) rem += repayTxs.filter(t => t.repayRole === 'principal').reduce((s, t) => s + (+t.amount || 0), 0);
    const { interest, principal } = L.splitRepayment(rem, loan.rate, amt);
    const pct = L.ratePct(loan);
    box.innerHTML = `<div class="rp-row"><span>利息 ${pct ? `還剩 ${money(rem)} × ${pct}% ÷ 12` : '無息'}</span><b class="r">${money(interest)}</b></div>
      <div class="rp-row"><span>本金 ${money(amt)} − ${money(interest)}</span><b>${money(principal)}</b></div>
      <p class="rp-note">利息 ${money(interest)} 會記成支出「利息」，算進這個月真正花掉的錢。<br>本金 ${money(principal)} 只會讓「${esc(loan.name)}」的還剩從 ${money(rem)} 變成 ${money(Math.max(0, rem - principal))}，不算花費。</p>`;
  };
  f.querySelectorAll('.tp').forEach(drawTp);
  sync();
  const growTitle = () => { f.title.style.height = 'auto'; f.title.style.height = Math.min(f.title.scrollHeight, 140) + 'px'; };
  f.title.addEventListener('input', growTitle); growTitle();
  f.title.addEventListener('input', () => guess());
  // 實收金額 ⇄ 標題最前面的 $金額，兩邊同步
  f.evAmt.addEventListener('input', () => { const v = +f.evAmt.value || 0; f.title.value = (v ? `$${v} ` : '') + stripAmt(f.title.value); growTitle(); });
  f.title.addEventListener('input', () => { if (kind() === 'event') f.evAmt.value = headAmt(f.title.value) || ''; });
  const dt = (d, t) => `${d}T${t || '00:00'}`;
  const setEnd = o => { f.endDate.value = o.date; setTp(f.querySelector('[data-tp=endTime]'), o.time); };
  const fixEnd = () => { // 開始改了：沒特別設定結束就跟著＝開始後一小時；結束比開始早也一律改回開始後一小時
    if (f.allDay.checked) { if (f.endDate.value < f.date.value) f.endDate.value = f.date.value; return; }
    if (!endTouched || dt(f.endDate.value, f.endTime.value) < dt(f.date.value, f.time.value)) setEnd(plusHour(f.date.value, f.time.value));
  };
  // 改分類：可以新增分類，也可以把同一家店的消費全部一起改
  const syncBox = f.querySelector('#sync');
  const others = () => L.sameMerchant(f.syncKey.value.trim(), kind()).filter(t => t.id !== txId);
  // 分類或公私有改，就問要不要把同一家店的一起改（只改公私也會問）
  const changed = () => tx0 && (f.category.value !== tx0.category || f.biz.value !== (tx0.biz || '私'));
  const showSync = () => {
    if (!syncBox) return;
    syncBox.classList.toggle('hide', !changed() || kind() !== tx0.type);
    f.querySelector('#sync-n').textContent = others().length;
    f.querySelector('#sync-to').textContent = `${f.category.value}・${f.biz.value === '公' ? '公帳' : '私帳'}`;
  };
  const nc = f.querySelector('#newcat'), ncName = f.querySelector('#newcat-name');
  fillCats();
  const addNew = async () => {
    const name = ncName.value.trim();
    if (!name) return C.toast('先打分類名稱');
    if (!L.catOf(name)) await db.add('categories', { name, kind: kk(), work: false, bizMode: '私', keywords: [], order: L.categories().length });
    nc.classList.add('hide'); ncName.value = ''; catTouched = true; pickCat(name);
  };
  f.querySelector('#newcat-ok').onclick = addNew;
  ncName.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); addNew(); } });
  f.syncKey?.addEventListener('input', showSync);
  f.querySelector('#cat-box').addEventListener('click', ev => {
    const b = ev.target.closest('[data-cat]'); if (!b) return;
    catTouched = true; pickCat(b.dataset.cat);
  });
  f.querySelector('#loan-pick')?.addEventListener('click', ev => {
    const b = ev.target.closest('[data-loan]'); if (!b) return;
    f.loanId.value = b.dataset.loan;
    f.querySelectorAll('#loan-pick .cc').forEach(x => x.classList.toggle('on', x === b));
    const loan = db.get('loans', b.dataset.loan);
    if (loan && !f.title.value.trim()) f.title.value = `${loan.name} ${+String(f.date.value).slice(5, 7)} 月還款`;
    if (loan && !+f.amount.value && loan.payment) f.amount.value = loan.payment;
    fillSplit();
  });
  f.amount.addEventListener('input', () => { if (kind() === 'repay') fillSplit(); });
  f.addEventListener('change', ev => {
    const n = ev.target.name;
    if (n === 'kind') {
      // 收入改成行程：金額一起帶過去，不會弄丟
      if (tx0?.type === 'income' && kind() === 'event' && !headAmt(f.title.value)) { f.evAmt.value = f.amount.value; f.evAmt.dispatchEvent(new Event('input')); }
      fillCats(); sync();
      if (!bizTouched && ['expense', 'income'].includes(kind())) setBiz(L.bizFor({ type: kk(), category: f.category.value, work: L.catOf(f.category.value)?.work }, f.date.value) || '私');
      guess(); showSync();
    }
    else if (n === 'biz') { bizTouched = true; showSync(); }
    else if (n === 'allDay') { sync(); fixEnd(); }
    else if (n === 'date' || n === 'time') { if (n === 'time') timeTouched = true; fixEnd(); }
    else if (n === 'endDate' || n === 'endTime') {
      endTouched = true;
      if (!f.allDay.checked && dt(f.endDate.value, f.endTime.value) < dt(f.date.value, f.time.value)) { endTouched = false; setEnd(plusHour(f.date.value, f.time.value)); C.toast('結束不能比開始早，已改成開始後一小時'); }
      else if (f.allDay.checked && f.endDate.value < f.date.value) f.endDate.value = f.date.value;
    }
  });
  f.querySelector('[data-tx-del]')?.addEventListener('click', async () => {
    if (!confirm('確定要刪除這筆嗎？')) return;
    await L.removeTransaction(txId);
    C.toast('已刪除'); C.closeModal(); C.render();
  });
  if (!editing) setTimeout(() => f.title.focus(), 50);
  f.onsubmit = async ev => {
    ev.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    if (d.kind === 'event') return saveEvent(d);
    if (d.kind === 'repay') {
      try {
        const r = await L.saveRepayment({ loanId: d.loanId, amount: d.amount, date: d.date, time: timeTouched ? d.time : (tx0?.time || ''), account: d.account, note: d.title, repayId: tx0?.repayId });
        C.toast(`已還款：利息 ${moneyTxt(r.interest)}、本金 ${moneyTxt(r.principal)}`); C.state.selDay = d.date; C.closeModal(); C.render();
      } catch (err) { C.toast(err.message); }
      return;
    }
    // ---- 記帳（支出、收入、繳卡費）----
    const amount = +d.amount || 0;
    if (!amount) return C.toast('請輸入金額');
    const tx = { type: d.kind, amount, note: d.title.trim(), date: d.date, time: timeTouched ? d.time : (tx0?.time || ''), memo: d.note };
    let msg = '已保存';
    if (d.kind === 'transfer') Object.assign(tx, { to: d.account, from: '銀行戶頭', category: '繳卡費', account: '', biz: '' });
    else {
      // 公私：畫面上選的（選分類時已經照分類自動帶好，自己按過就用自己按的）
      Object.assign(tx, { category: d.category, account: d.account, biz: d.biz, counts: L.catOf(d.category)?.counts === false ? false : true });
      if (changed() && d.kind === tx0.type && d.syncKey?.trim()) {
        const key = d.syncKey.trim();
        if (d.syncAll) {
          const list = others();
          await L.bulkEdit(list, { category: d.category, biz: d.biz });
          msg = `已把 ${list.length + 1} 筆一起改成「${d.category}・${d.biz === '公' ? '公帳' : '私帳'}」`;
        }
        if (d.syncRule) await db.saveSettings({ merchantRules: { ...L.merchantRules(), [key]: { category: d.category, biz: d.biz } } });
      }
    }
    const savedId = tx0 ? (await db.update('transactions', txId, tx), txId) : (await db.add('transactions', { ...tx, source: '手動' })).id;
    // 收入寫的是工作代號 → 行事曆一定要有這筆，客源和件數才算得到
    if (d.kind === 'income' && await L.linkJobIncome(savedId)) msg = '這是工作，已經連到行事曆的行程';
    C.toast(msg); C.state.selDay = tx.date; C.closeModal(); C.render();
  };
  async function saveEvent(d) {
    if (!d.title.trim()) return C.toast('請輸入行程標題');
    { const fixed = unglue(d.title.trim()); if (fixed) { f.title.value = fixed; f.title.dispatchEvent(new Event('input', { bubbles: true })); return C.toast('金額和代號黏在一起了，我補了空格，沒錯就再按一次保存'); } }
    // 結束沒有或比開始早，一律用開始後一小時，不會出現往前的時間
    let endD = d.endDate || d.date, endT = d.endTime;
    if (f.allDay.checked) { if (endD < d.date) endD = d.date; }
    else if (!endT || dt(endD, endT) < dt(d.date, d.time)) { const o = plusHour(d.date, d.time); endD = o.date; endT = o.time; }
    const rec = {
      title: d.title.trim(), date: d.date, endDate: endD > d.date ? endD : '', allDay: f.allDay.checked,
      time: f.allDay.checked ? '' : d.time, endTime: f.allDay.checked ? '' : endT, repeat: d.repeat, label: +d.label, note: d.note, lead: d.lead || L.leadFromTitle(d.title) || '',
    };
    const flat = rec.title.replace(/\s*\n\s*/g, ' '); // 標題打了好幾行：判斷工作代號、金額時當成一行
    // 標題是代號寫法就當成工作（例如 03.西區北區0.3 nam 賴）
    const p = parseLine(flat, { now: new Date(rec.date + 'T00:00:00'), categories: L.categories() });
    if (p?.event?.type === 'job') {
      const j = p.event;
      Object.assign(rec, { type: 'job', codeRaw: j.codeRaw, truck: j.truck, services: j.services, route: j.route, from: j.from, to: j.to, fromFloor: j.fromFloor, toFloor: j.toFloor, client: j.client, contact: j.contact });
      if (j.done) Object.assign(rec, { done: true, amount: j.amount });
    } else if (src?.type === 'job' && /\d/.test(rec.title) && !/^休/.test(rec.title)) rec.type = 'job'; // 本來就是工作，標題改得認不出代號也還是工作
    else rec.type = 'event';
    // 【規則】已經在行事曆上的行程，填了金額也永遠留著，錢連在行程底下。
    // 只有「新打的一筆」不是工作、有金額（-$1000 幫手、+$2000 紅包、$800 希塔）：今天和以前的直接存成收支，不放在行程
    // （未來的還是放行程，官網才會擋那個時段）
    if (!id && !tx0 && rec.type !== 'job' && p?.txs?.length && rec.date <= today() && !rec.repeat) {
      for (const t of p.txs) {
        const { matchJob, ...tx } = t;
        const row = { ...tx, date: rec.date, time: rec.time || '', source: '手動', raw: flat, account: tx.account || '現金', memo: rec.note || '' };
        row.biz = L.bizFor(row, rec.date);
        await db.add('transactions', row);
      }
      C.toast('這是收支，已存到收入／支出（不放在行程）'); C.state.selDay = rec.date; C.closeModal(); C.render(); return;
    }
    const inTx = p?.txs?.find(t => t.type === 'income');
    const undone = !inTx && src?.done && !copyFrom && AMT_HEAD.test(src.title || ''); // 把金額清掉＝改回未完成
    if (inTx) Object.assign(rec, { done: true, amount: inTx.amount });
    else if (undone) Object.assign(rec, { done: false, amount: 0 });
    const evId = id ? (await db.update('events', id, rec)).id : (await db.add('events', { done: false, amount: 0, ...rec, source: '手動' })).id;
    // 標題有金額 → 統計跟著改。本來就連著的那筆直接改金額，自己選過的付款方式、分類、公私都保留
    const pool = db.all('transactions').filter(x => x.eventId === evId || (tx0 && x.id === txId));
    const money = p?.txs?.length ? p.txs : null;
    if (money || undone || tx0) {
      for (const t of money || []) {
        const { matchJob, ...tx } = t;
        const i = pool.findIndex(x => x.type === tx.type), old = i < 0 ? null : pool.splice(i, 1)[0];
        const base = { amount: tx.amount, note: tx.note, date: rec.date, time: rec.time || '', eventId: evId, raw: flat };
        if (old && old.id !== txId) { await db.update('transactions', old.id, base); continue; }
        const row = { ...tx, ...base, source: '手動', account: old?.account || tx.account || '現金' };
        if (tx.type === 'income' && row.category === '其他收入' && L.isWorkEvent(rec)) Object.assign(row, { category: '搬家', work: true });
        row.biz = L.bizFor(row, rec.date);
        if (old) await db.update('transactions', old.id, row); else await db.add('transactions', row);
      }
      for (const x of pool) await db.remove('transactions', x.id);
    } else for (const x of pool) if (x.date !== rec.date) await db.update('transactions', x.id, { date: rec.date });
    C.toast(inTx ? `已完成，實收 ${moneyTxt(inTx.amount)}，行程留在行事曆` : undone ? '已改回未完成，收入已拿掉' : '已保存'); C.state.selDay = rec.date; C.closeModal(); C.render();
  }
}

// 時間選單：照 12／24 小時制畫（手機內建的時間欄位跟著手機設定，改不了，所以自己畫）。隱藏欄位存 24 小時制 HH:mm
export function drawTp(el) {
  const name = el.dataset.tp, v = (el.querySelector('input')?.value || el.dataset.v || '10:00'), [h, m] = v.split(':').map(Number);
  const mins = [...new Set([...Array(12)].map((_, i) => i * 5).concat(m))].sort((a, b) => a - b);
  const sel = (cls, opts, cur) => `<select class="${cls}">${opts.map(([val, t]) => `<option value="${val}" ${+val === +cur ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  const hours = is12() ? sel('tp-ap', [[0, '上午'], [1, '下午']], h >= 12 ? 1 : 0) + sel('tp-h', [...Array(12)].map((_, i) => [i + 1, i + 1]), h % 12 || 12)
    : sel('tp-h', [...Array(24)].map((_, i) => [i, pad(i)]), h);
  el.innerHTML = `<input type="hidden" name="${name}" value="${pad(h)}:${pad(m)}">${hours}${sel('tp-m', mins.map(x => [x, pad(x)]), m)}`;
  el.onchange = ev => {
    if (ev.target.type === 'hidden') return; // 自己送出的 change，讓它往上傳給表單就好
    ev.stopPropagation();
    let hh = +el.querySelector('.tp-h').value;
    if (is12()) hh = (hh % 12) + (+el.querySelector('.tp-ap').value ? 12 : 0);
    const hid = el.querySelector('input');
    hid.value = `${pad(hh)}:${pad(+el.querySelector('.tp-m').value)}`;
    hid.dispatchEvent(new Event('change', { bubbles: true }));
  };
}
const setTp = (el, t) => { el.dataset.v = t; el.querySelector('input').value = t; drawTp(el); };

// ================= 編輯標籤（名稱、顏色、自動配色）=================
export function openLabelEditor(back) {
  const ls = L.labels(), auto = L.autoLabels();
  C.openModal(`<form id="lbform"><div class="sheet-head"><button type="button" data-close>取消</button><b>編輯標籤</b><button type="submit" class="primary">保存</button></div>
    <p class="muted">點顏色可以換顏色，右邊可以改名稱。</p>
    ${ls.map(l => `<div class="f-row"><input type="color" name="c${l.id}" value="${l.color}" class="swatch"><input name="n${l.id}" value="${esc(l.name)}" placeholder="標籤名稱"></div>`).join('')}
    <h4>對話框輸入時自動用的標籤</h4>
    ${L.AUTO_KINDS.map(([k, t]) => `<div class="f-row"><span class="wide-label">${t}</span><select name="a_${k}">${ls.map(l => `<option value="${l.id}" ${auto[k] === l.id ? 'selected' : ''}>${esc(l.name || l.color)}</option>`).join('')}</select></div>`).join('')}
  </form>`);
  document.querySelector('#lbform').onsubmit = async ev => {
    ev.preventDefault();
    const d = Object.fromEntries(new FormData(ev.target));
    const labels = ls.map(l => ({ id: l.id, name: (d['n' + l.id] || '').trim(), color: d['c' + l.id] || l.color }));
    const autoLabels = Object.fromEntries(L.AUTO_KINDS.map(([k]) => [k, +d['a_' + k]]));
    await db.saveSettings({ labels, autoLabels });
    C.toast('標籤已保存');
    if (back) back(); else { C.closeModal(); C.render(); }
  };
}

// ================= 搜尋 =================
// 行程和收支都找得到；找到的收支可以「全部一起改」分類、公私（例：打 FACEBK → 一次改成廣告費／公帳）
let searchQ = '', searchTx = [];
function openSearch(q0 = '') {
  C.openModal(`<div class="sheet-head"><h3>搜尋</h3><button data-close>✕</button></div>
    <input id="c-q" placeholder="客人名字、地點、店名（例：FACEBK）" autocomplete="off" value="${esc(q0)}"><div id="c-res"></div>`);
  const q = document.querySelector('#c-q'), res = document.querySelector('#c-res');
  q.focus();
  q.oninput = () => {
    const k = q.value.trim().toLowerCase();
    searchQ = q.value.trim(); searchTx = [];
    if (!k) { res.innerHTML = ''; return; }
    const hit = db.all('events').filter(e => `${e.title} ${e.note || ''}`.toLowerCase().includes(k)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 60);
    const txs = db.all('transactions').filter(t => !t.eventId && `${t.note || ''} ${t.category || ''} ${t.memo || ''}`.toLowerCase().includes(k)).sort((a, b) => b.date.localeCompare(a.date));
    searchTx = txs.map(t => t.id);
    const d2 = d => d.slice(2).replace(/-/g, '/');
    res.innerHTML = (hit.length ? `<h4 class="day-sec">行程 <small class="muted">${hit.length} 筆</small></h4>` : '')
      + hit.map(e => `<div class="trow" data-c-ev="${e.id}"><span class="tt-time">${d2(e.date)}</span><span class="bar" style="background:${colorOf(e)}"></span><span class="tt-title">${esc(evTitle(e))}</span></div>`).join('')
      + (txs.length ? `<h4 class="day-sec">收支 <small class="muted">${txs.length} 筆</small><button class="primary sm" data-c-bulk="search">全部一起改</button></h4>` : '')
      + txs.slice(0, 80).map(t => `<div class="trow" data-c-tx="${t.id}">${txInner(t).replace(/^<span class="tt-time">[^<]*<\/span>/, `<span class="tt-time">${d2(t.date)}</span>`)}</div>`).join('')
      + (hit.length || txs.length ? '' : '<p class="muted center">找不到</p>')
      // 平常只有最近 3 個月在手機裡，要找更早的按這個（全部讀一次，同一次打開只讀一次）
      + (db.isAllLoaded('events') ? '' : '<button class="wide" id="c-more">也找 3 個月以前的行程</button>');
    const more = document.querySelector('#c-more');
    if (more) more.onclick = async () => { more.disabled = true; more.textContent = '讀取中…'; await db.ensureAll('events'); q.oninput(); };
  };
  if (q0) q.oninput();
}

// ================= 點擊 =================
document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-c-pub],[data-c-ev],[data-c-tx],[data-c-new],[data-c-edit],[data-c-dup],[data-c-copy],[data-c-del],[data-c-done],[data-c-undone],[data-c-mode],[data-c-today],[data-c-search],[data-c-week],[data-c-prev],[data-c-next],[data-c-labels],[data-c-tf],[data-c-mv],[data-c-show],[data-c-pick],[data-c-pickon],[data-c-bulk],[data-c-bulkset],[data-c-bulkok]');
  if (!t) return;
  ev.stopPropagation();
  const d = t.dataset, st = C.state;
  if (d.cTf !== undefined) {
    await db.saveSettings({ timeFormat: is12() ? '24' : '12' });
    document.querySelectorAll('[data-c-tf]').forEach(b => { b.textContent = tfLabel(); });
    document.querySelectorAll('.tp').forEach(drawTp);
    C.render(); return;
  }
  if (d.cMv) return applyDrop(d.cMv);
  if (d.cPick) { if (t.checked) pick?.add(d.cPick); else pick?.delete(d.cPick); const n = document.querySelector('#pick-n'); if (n) n.textContent = pick?.size || 0; return; }
  if (d.cPickon) { pick = d.cPickon === 'on' ? new Set() : null; return openDay(st.selDay, true); }
  if (d.cBulk === 'day') { const day = st.selDay; return openBulk([...(pick || [])], () => openDay(day)); }
  if (d.cBulk === 'search') { const q = searchQ; return openBulk(searchTx, () => openSearch(q)); }
  if (d.cBulkset !== undefined || d.cBulkok !== undefined) return bulkClick(d);
  if (d.cLabels !== undefined) {
    // 從新增／編輯表單進來：存完標籤回到表單，已經填的內容保留
    const f = document.querySelector('#evform');
    if (!f) return openLabelEditor();
    const draft = Object.fromEntries(new FormData(f)), allDay = f.allDay.checked, editId = f.dataset.id, editTx = f.dataset.tx;
    return openLabelEditor(() => {
      openForm(editId || null, draft.date, null, editTx || null);
      const g = document.querySelector('#evform');
      g.querySelector(`[name=kind][value="${draft.kind}"]`)?.click();
      for (const [k, v] of Object.entries(draft)) if (g[k] && g[k].type !== 'radio' && k !== 'label' && k !== 'kind') g[k].value = v;
      g.querySelectorAll('.tp').forEach(drawTp); // 時間選單照剛填的值重畫
      g.allDay.checked = allDay; g.allDay.dispatchEvent(new Event('change'));
      g.querySelector(`[name=label][value="${draft.label}"]`)?.click();
    });
  }
  if (d.cPub) { if (await togglePublish(d.cPub)) C.render(); }
  else if (d.cEv) openForm(d.cEv);
  else if (d.cTx) C.editTx(d.cTx);
  else if (d.cNew !== undefined) openForm(null, d.cNew || st.selDay || today());
  else if (d.cEdit) openForm(d.cEdit);
  else if (d.cDup) openForm(null, null, d.cDup);
  else if (d.cCopy) { const e = db.get('events', d.cCopy); navigator.clipboard?.writeText(`${evTitle(e)}${e.note ? '\n' + e.note : ''}`).then(() => C.toast('已複製')); }
  else if (d.cDel) {
    if (!confirm('確定要刪除這個行程嗎？')) return;
    await db.remove('events', d.cDel);
    for (const x of db.all('transactions').filter(x => x.eventId === d.cDel)) await db.remove('transactions', x.id);
    C.toast('已刪除'); C.closeModal(); C.render();
  }
  else if (d.cDone) markDone(d.cDone);
  else if (d.cUndone) undoDone(d.cUndone);
  else if (d.cMode) { st.calMode = d.cMode; st.weekOff = 0; C.render(); }
  else if (d.cShow) { st.calShow = d.cShow; try { localStorage.calShow = d.cShow; } catch { } C.render(); }
  else if (d.cToday !== undefined) { st.calYm = today().slice(0, 7); st.selDay = today(); st.weekOff = 0; C.render(); }
  else if (d.cSearch !== undefined) openSearch();
  else if (d.cWeek) { st.weekOff = (st.weekOff || 0) + +d.cWeek; C.render(); }
  else if (d.cPrev !== undefined || d.cNext !== undefined) {
    const n = d.cNext !== undefined ? 1 : -1;
    if (st.calMode === 'week') st.weekOff = (st.weekOff || 0) + n; else st.calYm = ymAdd(st.calYm, n);
    C.render();
  }
}, true);

// 視窗大小改變（手機轉橫、電腦拉寬）時重畫
let rz;
window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (C?.state.tab === 'cal') C.render(); }, 200); });

// 左右滑換月（週曆換週）
let touch = null;
document.addEventListener('touchstart', e => { touch = e.target.closest('#calgrid') ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
document.addEventListener('touchend', e => {
  if (!touch || Date.now() < suppressUntil) { touch = null; return; }
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y; touch = null;
  if (Math.abs(dx) < 60 || Math.abs(dy) > Math.abs(dx)) return;
  const st = C.state;
  if (st.calMode === 'week') st.weekOff = (st.weekOff || 0) + (dx < 0 ? 1 : -1);
  else st.calYm = ymAdd(st.calYm, dx < 0 ? 1 : -1);
  C.render();
});

// ================= 拖移行程：長按 → 拖到別天 → 選「移動」或「複製」 =================
// 月曆（行程條帶）和週曆（行程列）都能拖。滑動換月、上下捲動不受影響：要按住不動約 0.4 秒才開始拖。
let drag = null, press = null, pending = null, suppressUntil = 0, lastTouch = 0;
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);
const inRect = (el, x, y) => { const r = el.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };
const dayAt = (x, y) => document.elementFromPoint(x, y)?.closest('#calgrid [data-day]')?.dataset.day || '';
const evIdOf = el => el.dataset.evid || el.dataset.cEv;

function pressStart(x, y, mouse) {
  if (!C || C.state.tab !== 'cal' || document.querySelector('#modal.open')) return;
  const el = [...document.querySelectorAll('#calgrid .seg[data-evid], #calgrid .wi[data-c-ev]')].find(n => inRect(n, x, y));
  if (!el) return;
  press = { el, x, y, timer: setTimeout(() => dragBegin(x, y), mouse ? 250 : 400) };
}
function dragBegin(x, y) {
  const rec = press && db.get('events', evIdOf(press.el)); if (!rec) { press = null; return; }
  const day = dayAt(x, y) || rec.date;
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost'; ghost.textContent = evTitle(rec);
  document.body.appendChild(ghost);
  drag = { id: rec.id, grab: day, target: day, ghost, el: press.el };
  press.el.style.opacity = '.35'; press = null; suppressUntil = Infinity;
  navigator.vibrate?.(15); dragMove(x, y);
}
function dragMove(x, y) {
  drag.ghost.style.left = x + 'px'; drag.ghost.style.top = y + 'px';
  const d = dayAt(x, y);
  document.querySelectorAll('.dropt').forEach(n => n.classList.remove('dropt'));
  if (d) document.querySelectorAll(`#calgrid [data-day="${d}"]`).forEach(n => n.classList.add('dropt'));
  drag.target = d || drag.grab;
}
function dragEnd(cancel) {
  clearTimeout(press?.timer); press = null;
  if (!drag) return;
  const { id, grab, target, ghost, el } = drag; drag = null;
  ghost.remove(); el.style.opacity = '';
  document.querySelectorAll('.dropt').forEach(n => n.classList.remove('dropt'));
  suppressUntil = Date.now() + 350;
  if (cancel || target === grab) return;
  const rec = db.get('events', id); if (!rec) return;
  pending = { id, delta: daysBetween(grab, target) };
  C.openModal(`<div class="sheet-head"><h3>${fmtDay(target)}</h3><button data-close>✕</button></div>
    <p class="ev-title">${esc(evTitle(rec))}</p><p class="muted">要把這個行程移過來，還是複製一份？</p>
    <div class="row"><button class="primary" data-c-mv="move">移動</button><button data-c-mv="copy">複製</button><button data-close>取消</button></div>`);
}
async function applyDrop(mode) {
  const p = pending; pending = null;
  const rec = p && db.get('events', p.id); if (!rec) return C.closeModal();
  const date = addDays(rec.date, p.delta), endDate = rec.endDate ? addDays(rec.endDate, p.delta) : '';
  if (mode === 'move') {
    await db.update('events', rec.id, { date, endDate });
    for (const x of db.all('transactions').filter(x => x.eventId === rec.id)) await db.update('transactions', x.id, { date: addDays(x.date, p.delta) });
    C.toast('已移動');
  } else {
    // 複製：不帶收入（標題前面的 $金額 拿掉、算未完成），也不帶重複
    const { id: _id, ...rest } = rec;
    await db.add('events', { ...rest, date, endDate, done: false, amount: 0, repeat: '', source: '手動', title: (rec.title || '').replace(/^\s*-?\$\d+\s*/, '') });
    C.toast('已複製');
  }
  C.state.selDay = date; C.closeModal(); C.render();
}
const xy = e => (e.touches?.[0] || e.changedTouches?.[0] || e);
document.addEventListener('touchstart', e => { lastTouch = Date.now(); if (e.touches.length === 1) pressStart(e.touches[0].clientX, e.touches[0].clientY, false); }, { passive: true });
document.addEventListener('touchmove', e => {
  const t = xy(e);
  if (drag) { e.preventDefault(); dragMove(t.clientX, t.clientY); }
  else if (press && Math.hypot(t.clientX - press.x, t.clientY - press.y) > 10) { clearTimeout(press.timer); press = null; }
}, { passive: false });
document.addEventListener('touchend', () => dragEnd(false));
document.addEventListener('touchcancel', () => dragEnd(true));
document.addEventListener('mousedown', e => { if (e.button === 0 && Date.now() - lastTouch > 800) pressStart(e.clientX, e.clientY, true); });
document.addEventListener('mousemove', e => {
  if (drag) dragMove(e.clientX, e.clientY);
  else if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) { clearTimeout(press.timer); press = null; }
});
document.addEventListener('mouseup', () => { if (Date.now() - lastTouch > 800) dragEnd(false); else clearTimeout(press?.timer); });
// 拖完放開時瀏覽器會再送一個 click，吃掉它，免得打開當天清單
window.addEventListener('click', e => { if (Date.now() < suppressUntil) { e.stopPropagation(); e.preventDefault(); } }, true);
document.addEventListener('contextmenu', e => { if (e.target.closest('#calgrid') && (press || drag)) e.preventDefault(); });

// 客源：在行程詳情選一下就存
document.addEventListener('change', async e => {
  const el = e.target.closest?.('[data-lead]'); if (!el) return;
  await db.update('events', el.dataset.lead, { lead: el.value });
  C.toast(el.value ? `客源：${el.value}` : '已清除客源'); C.render();
});
