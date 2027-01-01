// 薪水計算（純函式，不讀資料庫）。2027-01 起用新規則；更早的工作仍走 staff.js 舊公式。
// 金額四捨五入到元。比例拆帳時先算每人精確值，再把四捨五入差額補在最後一人，讓加總等於應拆的一半。

export const NEW_PAY_FROM = '2027-01';
export const MEAL = 100;
export const OT_AFTER = 9;
export const OT_MULT = 1.33;
export const KM_RATE = 15;

export const JUNK_PARTS = [['haul', 0.6, '搬運'], ['unload', 0.4, '下貨']];
export const WASTE_PARTS = [['haul', 0.4, '搬運'], ['sort', 0.3, '整理分類'], ['dump', 0.3, '丟棄']];

export const usesNewPay = date => String(date || '').slice(0, 7) >= NEW_PAY_FROM;
export const payrollKey = (month, staffId) => `薪資|${month}|${staffId}`;
export const payrollTxId = (month, staffId) => `pay-${month}-${staffId}`;

const n = v => +v || 0;
const round = v => Math.round(n(v));

// 外縣市：來回公里 × 15，無條件捨去到百元。台中市內 0。
export function kmCost(km, outCity) {
  if (!outCity) return 0;
  return Math.floor(n(km) * KM_RATE / 100) * 100;
}

export function hoursBetween(start, end) {
  if (!start || !end) return 0;
  const h = (new Date(end) - new Date(start)) / 36e5;
  return h > 0 ? Math.round(h * 2) / 2 : 0;
}

// 時數：工作單已確認的 > 抵達～完成 > 0（沒有最低時數，也不再預設 3 小時）
export function hoursOfCrew(c, ack = {}) {
  if (c && c.hoursSet && n(c.hours) >= 0 && c.hours !== '' && c.hours != null) return n(c.hours);
  if (n(c?.hours) > 0) return n(c.hours);
  // null＝老闆把抵達／完成清空，不要再回頭用打卡時間
  const start = c?.clockIn === null ? '' : (c?.clockIn || ack.start);
  const end = c?.clockOut === null ? '' : (c?.clockOut || ack.end);
  return hoursBetween(start, end);
}

export function jobRevenue(e, amount) {
  const move = n(e.payMove), junk = n(e.payJunk), waste = n(e.payWaste), pack = n(e.payPack), recycle = n(e.payRecycle);
  const split = move + junk + waste + pack + recycle;
  if (split > 0) return { move, junk, waste, pack, recycle, total: split };
  const amt = n(amount);
  const svc = e.services || [];
  if (svc.includes('7') && !svc.includes('3') && !svc.includes('8')) return { move: 0, junk: amt, waste: 0, pack: 0, recycle: 0, total: amt };
  return { move: amt, junk: 0, waste: 0, pack: 0, recycle: 0, total: amt };
}

const partIds = parts => parts.map(p => p[0]);
const didParts = (c, key, parts) => {
  const got = c?.[key];
  if (!Array.isArray(got)) return partIds(parts);
  return got;
};

// 清運／廢棄物：某一段只算給有做那段的人；同一段有好幾人就平分。全部的人都做完全部段時，每人拿到這筆收入的 100% 權重。
export function partCredit(amount, parts, person, people, key) {
  if (!amount) return 0;
  const allDidAll = people.every(p => partIds(parts).every(id => didParts(p, key, parts).includes(id)));
  if (allDidAll) return amount;
  let sum = 0;
  for (const [id, pct] of parts) {
    const doers = people.filter(p => didParts(p, key, parts).includes(id));
    if (doers.some(d => d.sid === person.sid) && doers.length) sum += amount * pct / doers.length;
  }
  return sum;
}

export function personCredit(person, rev, comPeople) {
  return rev.move + rev.pack + rev.recycle
    + partCredit(rev.junk, JUNK_PARTS, person, comPeople, 'junkParts')
    + partCredit(rev.waste, WASTE_PARTS, person, comPeople, 'wasteParts');
}

// 公司先拿一半。% 加總 ≤ 100：每人＝一半 × 自己的 % × 權重。
// % 加總 > 100：改成一半 × 自己的% ÷ 總% × 權重，把這一半拆完。
export function splitCommission(half, people) {
  const sumPct = people.reduce((s, p) => s + n(p.pct), 0);
  const prop = sumPct > 100;
  const rows = people.map(p => {
    const ratio = p.ratio == null ? 1 : n(p.ratio);
    const exact = prop ? half * n(p.pct) / sumPct * ratio : half * n(p.pct) / 100 * ratio;
    return { ...p, exact, pay: round(exact) };
  });
  if (prop && rows.length) {
    const want = round(rows.reduce((s, r) => s + r.exact, 0));
    const drift = want - rows.reduce((s, r) => s + r.pay, 0);
    rows[rows.length - 1].pay += drift;
  }
  return { sumPct, prop, rows, half: round(half) };
}

export function slipOf({ base = 0, ot = 0, bonus = 0, meal = 0 }) {
  const s = { base: round(base), ot: round(ot), bonus: round(bonus), meal: round(meal) };
  s.total = s.base + s.ot + s.bonus + s.meal;
  return s;
}

// 同一人同一天：先做的工作先吃正常時數，超過 9 小時的部分算加班。
export function allocateDayHours(jobs) {
  let used = 0;
  return jobs.map(j => {
    const h = Math.max(0, n(j.hours));
    const regular = Math.max(0, Math.min(h, OT_AFTER - used));
    const otHours = h - regular;
    used += h;
    return { ...j, hours: h, regular, otHours };
  });
}

export function hourlyPay(regular, otHours, rate) {
  const r = n(rate);
  return { base: round(regular * r), ot: round(otHours * r * OT_MULT) };
}

const payAsOf = (c, st) => c.payAs || (st?.role === 'temp' ? 'hour' : 'com');

/**
 * 算同一天的工作（新規則）。jobs 依時間排序。
 * staffById(sid) → { id, role, wage, pct, tier }
 * ackOf(sid, eid) → { start, end }
 */
export function payDay(jobs, { staffById, ackOf = () => ({}), trial = {} } = {}) {
  const list = [...jobs].sort((a, b) => (a.time || '').localeCompare(b.time || '') || String(a.id).localeCompare(String(b.id)));
  const dayHours = {};
  for (const e of list) {
    for (const c of e.crew || []) {
      const st = staffById(c.sid); if (!st) continue;
      const hours = trial.hours?.[e.id]?.[c.sid] != null ? n(trial.hours[e.id][c.sid]) : hoursOfCrew(c, ackOf(c.sid, e.id));
      (dayHours[c.sid] ||= []).push({ eid: e.id, hours, rate: n(c.wage ?? st.wage), payAs: payAsOf(c, st) });
    }
  }
  const hourRows = {};
  for (const [sid, rows] of Object.entries(dayHours)) {
    allocateDayHours(rows).forEach(r => { hourRows[`${sid}|${r.eid}`] = r; });
  }
  const mealOn = {};
  for (const e of list) {
    for (const c of e.crew || []) {
      const row = hourRows[`${c.sid}|${e.id}`];
      const worked = (row && row.hours > 0) || e.done || c.clockIn || c.clockOut;
      if (!worked) continue;
      if (!mealOn[c.sid]) mealOn[c.sid] = e.id;
    }
  }

  return list.map(e => payOne(e, { staffById, ackOf, trial, hourRows, mealOn }));
}

function payOne(e, { staffById, ackOf, trial, hourRows, mealOn }) {
  const crew = (e.crew || []).map(c => ({ ...c, st: staffById(c.sid) })).filter(c => c.st);
  const trialAmt = trial.amount?.[e.id];
  const done = trialAmt != null ? n(trialAmt) > 0 : (!!e.done && n(e.amount) > 0);
  const amount = done ? (trialAmt != null ? n(trialAmt) : n(e.amount)) : 0;
  const outCity = e.outCity != null ? !!e.outCity : n(e.km) > 0;
  const km = n(e.km), fuel = kmCost(km, outCity);
  const rev = jobRevenue(e, amount);

  const people = crew.map(c => {
    const hr = hourRows[`${c.sid}|${e.id}`] || { hours: 0, regular: 0, otHours: 0, rate: n(c.wage ?? c.st.wage) };
    const payAs = payAsOf(c, c.st);
    const hp = hourlyPay(hr.regular, hr.otHours, hr.rate || n(c.wage ?? c.st.wage));
    return {
      ...c, payAs, hours: hr.hours, regular: hr.regular, otHours: hr.otHours,
      wage: n(c.wage ?? c.st.wage), pct: n(trial.pct?.[e.id]?.[c.sid] ?? c.pct ?? c.st.pct),
      hourBase: hp.base, hourOt: hp.ot, hourPay: hp.base + hp.ot,
      bonus: n(trial.bonus?.[e.id]?.[c.sid] ?? c.bonus),
      meal: mealOn[c.sid] === e.id ? MEAL : 0,
      junkParts: didParts(c, 'junkParts', JUNK_PARTS),
      wasteParts: didParts(c, 'wasteParts', WASTE_PARTS),
    };
  });

  const hourly = people.filter(p => p.payAs === 'hour');
  const helperCost = hourly.reduce((s, p) => s + p.hourPay, 0);
  const distributable = done ? rev.total - helperCost - fuel : null;
  const half = done ? Math.max(0, distributable) / 2 : null;
  const comPeople = people.filter(p => p.payAs === 'com');
  const credits = comPeople.map(p => {
    const credit = personCredit(p, rev, comPeople);
    return { ...p, credit, ratio: rev.total ? credit / rev.total : 0 };
  });
  const split = done ? splitCommission(half, credits) : { rows: credits.map(p => ({ ...p, pay: null })), sumPct: 0, prop: false, half: null };
  const comPay = {};
  split.rows.forEach(r => { comPay[r.sid] = r.pay; });

  const slips = people.map(p => {
    const base = p.payAs === 'com' ? (done ? comPay[p.sid] : null) : p.hourBase;
    const ot = p.payAs === 'com' ? 0 : p.hourOt;
    const ready = p.payAs === 'hour' ? (p.hours > 0 || done) : done;
    const slip = ready && base != null ? slipOf({ base, ot, bonus: p.bonus, meal: p.meal }) : null;
    const credit = credits.find(x => x.sid === p.sid);
    return { ...p, base, ot, slip, pay: slip ? slip.total : null, comPay: p.payAs === 'com' ? comPay[p.sid] : null, ratio: credit?.ratio ?? null, credit: credit?.credit ?? null };
  });
  const by = {}; slips.forEach(p => { by[p.sid] = p; });
  const staffPay = slips.reduce((s, p) => s + (p.pay || 0), 0);
  const keep = done ? amount - fuel - staffPay : null;
  return {
    id: e.id, date: e.date, done, amount, rev, km, outCity, kmCost: fuel, helperCost,
    distributable, half, companyHalf: half, sumPct: split.sumPct, prop: split.prop,
    people: slips, by, staffPay, keep, newRules: true,
  };
}

export function payMonthJobs(jobs, ctx) {
  const byDay = {};
  for (const e of jobs) (byDay[e.date] ||= []).push(e);
  return Object.keys(byDay).sort().flatMap(d => payDay(byDay[d], ctx));
}

export function monthCards(pays, staffById) {
  const map = new Map();
  for (const P of pays) for (const p of P.people) {
    if (!p.slip) continue;
    const st = staffById(p.sid);
    const card = map.get(p.sid) || { sid: p.sid, name: st?.name || p.sid, base: 0, ot: 0, bonus: 0, meal: 0, total: 0, jobs: [] };
    card.base += p.slip.base; card.ot += p.slip.ot; card.bonus += p.slip.bonus; card.meal += p.slip.meal; card.total += p.slip.total;
    card.jobs.push({ eid: P.id, date: P.date, slip: p.slip, payAs: p.payAs });
    map.set(p.sid, card);
  }
  return [...map.values()];
}

export function helperRatio(helperCost, workIncome) {
  if (!(n(workIncome) > 0)) return null;
  return n(helperCost) / n(workIncome);
}

const isPayrollTx = t => t && (t.source === '薪資' || String(t.payrollKey || '').startsWith('薪資|') || String(t.id || '').startsWith('pay-'));
export function manualHelperTxs(txs, month) {
  return (txs || []).filter(t => t.type === 'expense' && t.category === '幫手' && String(t.date || '').slice(0, 7) === month && !isPayrollTx(t));
}

// 記入帳本：同一人同一月固定一筆。mode＝full 全額、diff 只補差額、skip 不記。
export function planPayrollPosts({ month, cards, txs, mode = 'full', date }) {
  if (mode === 'skip') return [];
  const manual = manualHelperTxs(txs, month);
  const manualSum = manual.reduce((s, t) => s + n(t.amount), 0);
  const payrollSum = cards.reduce((s, c) => s + n(c.total), 0);
  let factor = 1;
  if (mode === 'diff') {
    const gap = Math.max(0, payrollSum - manualSum);
    factor = payrollSum > 0 ? gap / payrollSum : 0;
  }
  const day = date || `${month}-01`;
  const posts = [];
  let allocated = 0;
  cards.forEach((c, i) => {
    let amount = round(n(c.total) * factor);
    if (mode === 'diff' && i === cards.length - 1) amount = Math.max(0, round(Math.max(0, payrollSum - manualSum)) - allocated);
    allocated += amount;
    if (!(amount > 0) && mode === 'diff') return;
    const id = payrollTxId(month, c.sid);
    const old = (txs || []).find(t => t.id === id || t.payrollKey === payrollKey(month, c.sid));
    posts.push({
      id, payrollKey: payrollKey(month, c.sid), staffId: c.sid,
      type: 'expense', amount, category: '幫手', work: true, biz: '公', account: '現金',
      date: old?.date || day, note: `${c.name} ${month} 薪水`, source: '薪資',
      slip: { base: c.base, ot: c.ot, bonus: c.bonus, meal: c.meal, total: c.total },
      update: !!old,
    });
  });
  return posts;
}
