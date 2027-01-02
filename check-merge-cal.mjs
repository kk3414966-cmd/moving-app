// 合併後的行事曆：月曆仍看得到行程名稱和每天金額。
// 執行：node check-merge-cal.mjs
const mem = {};
globalThis.localStorage = {
  getItem: k => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: k => { delete mem[k]; },
};
globalThis.location = { search: '?local', origin: 'http://local', pathname: '/' };
globalThis.window = { innerWidth: 390, addEventListener() {} };
const el = () => ({ id: '', textContent: '', style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, querySelector: () => null, querySelectorAll: () => [] });
globalThis.document = {
  getElementById: () => null,
  createElement: el,
  head: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
};

const db = await import('./store.js');
const L = await import('./ledger.js');
const CAL = await import('./calendar.js');
const S = await import('./staff.js');

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) console.log('ok  ', name);
  else { failed++; console.log('FAIL', name, detail); }
};

await db.init();
await L.seed();
await db.add('events', { id: 'job-cal', type: 'job', title: '測試北屯→西屯 王先生', date: '2027-01-02', time: '09:00', endTime: '12:00', from: '北屯', to: '西屯', client: '王先生', truck: '3.5', done: true, amount: 1111 });
await db.add('transactions', { id: 'tx-in', type: 'income', amount: 1111, category: '搬家', date: '2027-01-02', biz: '公', eventId: 'job-cal' });
await db.add('transactions', { id: 'tx-out', type: 'expense', amount: 222, category: '加油', date: '2027-01-02', biz: '公' });

const state = { tab: 'cal', calYm: '2027-01', calMode: 'month', selDay: '2027-01-02' };
CAL.initCalendar({ state, openModal() {}, closeModal() {}, toast() {}, render() {} });
S.initStaff({ openModal() {}, closeModal() {}, toast() {}, render() {}, openEvent() {}, modalHead: t => t });
const html = CAL.calView();
ok('月曆看得到行程名稱', html.includes('測試北屯→西屯 王先生'), html.slice(0, 200));
ok('月曆看得到當天收入金額', html.includes('+1,111') || html.includes('+1111'), '沒有收入合計');
ok('月曆看得到當天支出金額', html.includes('−222') || html.includes('-222') || html.includes('−222'), '沒有支出合計');
ok('點選日下面有工作卡片', html.includes('cal-job') && html.includes('王先生'));
ok('工作卡片有派人／換人／薪水／發布或修改', /換人|派人/.test(html) && html.includes('這趟薪水') && html.includes('修改'));
ok('行事曆頁有薪資和員工按鈕', html.includes('薪資') && html.includes('員工'));

if (failed) {
  console.log(`\n${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過');
