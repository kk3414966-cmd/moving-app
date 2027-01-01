// 統計頁卡費月份：看 12 月 → 截止日在 1 月的帳單；還沒帳單就用這個月刷卡估算。
// 執行：node check-card-month.mjs
const mem = {};
globalThis.localStorage = {
  getItem: k => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: k => { delete mem[k]; },
};
globalThis.location = { search: '?local' };
globalThis.window = { addEventListener() {} };

const db = await import('./store.js');
const L = await import('./ledger.js');

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) console.log('ok  ', name);
  else { failed++; console.log('FAIL', name, detail); }
};
const eq = (name, got, want) => ok(name, got === want, `得到 ${got}，應為 ${want}`);

await db.init();
await db.add('settings', {
  id: 'main',
  cardStatements: {
    台新: [
      { bank: '台新', amount: 6921, dueDate: '2026-12-09', msgId: 'ts-nov', subject: '台新銀行2026年11月信用卡電子帳單' },
      { bank: '台新', amount: 9961, dueDate: '2027-01-08', msgId: 'ts-dec', subject: '台新銀行2026年12月信用卡電子帳單' },
    ],
    匯豐: [
      { bank: '匯豐', amount: 22913, dueDate: '2026-12-12', msgId: 'hs-nov' },
      { bank: '匯豐', amount: 20170, dueDate: '2027-01-13', msgId: 'hs-dec' },
    ],
    聯邦: [
      { bank: '聯邦', amount: 12648, dueDate: '2026-12-14', msgId: 'ub-nov' },
    ],
  },
});
await db.addMany('transactions', [
  { id: 'ts0', account: '台新', date: '2026-10-21', amount: 80, type: 'expense', externalId: 'ts-nov#statement#0' },
  { id: 'ts1', account: '台新', date: '2026-11-19', amount: 6841, type: 'expense', externalId: 'ts-nov#statement#1' },
  { id: 'ts2', account: '台新', date: '2026-11-20', amount: 1200, type: 'expense', externalId: 'ts-dec#statement#0' },
  { id: 'ts3', account: '台新', date: '2026-12-19', amount: 8761, type: 'expense', externalId: 'ts-dec#statement#1' },
  { id: 'hs0', account: '匯豐', date: '2026-11-18', amount: 22913, type: 'expense', externalId: 'hs-nov#statement#0' },
  { id: 'hs1', account: '匯豐', date: '2026-11-22', amount: 5000, type: 'expense', externalId: 'hs-dec#statement#0' },
  { id: 'hs2', account: '匯豐', date: '2026-12-18', amount: 15170, type: 'expense', externalId: 'hs-dec#statement#1' },
  { id: 'ub1', account: '聯邦', date: '2026-12-03', amount: 8000, type: 'expense' },
  { id: 'ub2', account: '聯邦', date: '2026-12-20', amount: 4000, type: 'expense' },
  { id: 'ub3', account: '聯邦', date: '2026-12-21', amount: 648, type: 'income' },
]);

const dueJan = L.cardBills('2027-01');
eq('截止日在 1 月：台新用 9,961', dueJan.bills.台新, 9961);
eq('截止日在 1 月：匯豐用 20,170', dueJan.bills.匯豐, 20170);
eq('截止日在 1 月：台新截止 1/8', dueJan.dueDate.台新, '2027-01-08');

const dec = L.cardBillsForView('2026-12');
eq('看 2026-12：台新顯示下個月要繳 9,961', dec.bills.台新, 9961);
eq('看 2026-12：匯豐顯示下個月要繳 20,170', dec.bills.匯豐, 20170);
eq('看 2026-12：台新截止日 1/8', dec.dueDate.台新, '2027-01-08');
eq('看 2026-12：匯豐截止日 1/13', dec.dueDate.匯豐, '2027-01-13');
ok('看 2026-12：不是 12 月截止的上期 6,921', dec.bills.台新 !== 6921);
eq('看 2026-12：台新帳單期間從 11/20', dec.period.台新?.from, '2026-11-20');
eq('看 2026-12：台新帳單期間到 12/19', dec.period.台新?.to, '2026-12-19');
ok('看 2026-12：台新有帳單，不是估算', !dec.estimated.台新);

eq('看 2026-12：聯邦還沒 1 月帳單，用 12 月刷卡估算', dec.bills.聯邦, 8000 + 4000 - 648);
ok('看 2026-12：聯邦標估算', dec.estimated.聯邦 === true);
ok('看 2026-12：聯邦沒有截止日', !dec.dueDate.聯邦);

const chatDec = L.cardBills('2026-12');
eq('對話框「本月要繳」仍看 12 月截止：台新 6,921', chatDec.bills.台新, 6921);

if (failed) {
  console.log(`\n${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過');
