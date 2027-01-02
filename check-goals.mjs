// 首頁營業額目標預設：max(去年同月 × 1.05, 近 3 個月平均)
// 執行：node check-goals.mjs
const mem = {};
globalThis.localStorage = {
  getItem: k => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: k => { delete mem[k]; },
};
globalThis.location = { search: '?local' };
globalThis.window = { addEventListener() {} };
const { defaultRevenueGoal } = await import('./ledger.js');

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) console.log('ok  ', name);
  else { failed++; console.log('FAIL', name, detail); }
};
const eq = (name, got, want) => ok(name, got === want, `得到 ${got}，應為 ${want}`);

const table = {
  '2026-01': 100000,
  '2026-10': 80000,
  '2026-11': 90000,
  '2026-12': 100000,
};
eq('去年同月加一成比較大', defaultRevenueGoal('2027-01', ym => table[ym] || 0), 105000);

const table2 = {
  '2026-01': 50000,
  '2026-10': 120000,
  '2026-11': 120000,
  '2026-12': 120000,
};
eq('近 3 個月平均比較大', defaultRevenueGoal('2027-01', ym => table2[ym] || 0), 120000);

eq('都沒資料就是 0', defaultRevenueGoal('2027-01', () => 0), 0);
eq('只有近月、沒有去年', defaultRevenueGoal('2027-01', ym => ym === '2026-12' ? 90000 : 0), 30000);

if (failed) {
  console.log(`\n${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過');
