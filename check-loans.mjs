// 借款：還款拆利息／本金、統計不算還本金與借款入帳、借款依利率排序。
// 執行：node check-loans.mjs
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
const eq = (name, got, want) => ok(name, got === want, `得到 ${JSON.stringify(got)}，應為 ${JSON.stringify(want)}`);

await db.init();
await L.seed();

const land = L.splitRepayment(1820000, 2.5, 15000);
eq('土地借款利息＝還剩×2.5%÷12', land.interest, 3792);
eq('土地借款本金＝15000−利息', land.principal, 11208);

const zero = L.splitRepayment(150000, 0, 10000);
eq('無息利息 0', zero.interest, 0);
eq('無息全部本金', zero.principal, 10000);

const tiny = L.splitRepayment(100000, 12, 500);
ok('利息不會超過這次還的金額', tiny.interest <= 500 && tiny.principal >= 0);

await db.add('loans', { id: 'ln-low', name: '測試低利', original: 100000, remaining: 80000, rate: 2.5, payDay: 5, payment: 5000, lenderKind: '銀行' });
await db.add('loans', { id: 'ln-high', name: '測試高利', original: 50000, remaining: 40000, rate: 6.8, payDay: 5, payment: 3000, lenderKind: '銀行' });
await db.add('loans', { id: 'ln-zero', name: '測試無息', original: 20000, remaining: 15000, rate: 0, payDay: 10, payment: 2000, lenderKind: '家人' });
const sorted = L.sortLoansByRate().map(x => x.id);
eq('利率高的排前面', sorted.join(','), 'ln-high,ln-low,ln-zero');

await db.addMany('transactions', [
  { id: 'inc1', type: 'income', amount: 10000, category: '搬家', date: '2027-01-08', biz: '公' },
  { id: 'exp1', type: 'expense', amount: 350, category: '餐飲', date: '2027-01-08', biz: '私' },
  { id: 'int1', type: 'expense', amount: 3792, category: '利息', date: '2027-01-05', biz: '私' },
  { id: 'pri1', type: 'expense', amount: 11208, category: '還本金', date: '2027-01-05', biz: '私', counts: false },
  { id: 'loanin', type: 'income', amount: 50000, category: '借款入帳', date: '2027-01-03', biz: '私', counts: false },
  { id: 'cardpay', type: 'expense', amount: 8000, category: '轉帳－繳卡費', date: '2027-01-09', biz: '私', counts: false },
  { id: 'tr1', type: 'transfer', amount: 8000, category: '繳卡費', date: '2027-01-09', to: '台新' },
]);
const s = L.monthStats('2027-01');
eq('統計收入不含借款入帳', s.totalIncome, 10000);
eq('統計支出含利息、不含還本金與繳卡費', s.totalExpense, 350 + 3792);
ok('還本金不算花費', !L.countsAsExpense(db.get('transactions', 'pri1')));
ok('借款入帳不算收入', !L.countsAsIncome(db.get('transactions', 'loanin')));
ok('利息算花費', L.countsAsExpense(db.get('transactions', 'int1')));

await L.saveRepayment({ loanId: 'ln-high', amount: 3000, date: '2027-01-05', account: '銀行戶頭' });
const after = db.get('loans', 'ln-high');
const hi = L.splitRepayment(40000, 6.8, 3000);
eq('還款後還剩扣本金', L.loanRemaining(after), 40000 - hi.principal);
ok('還款有記利息帳', db.all('transactions').some(t => t.loanId === 'ln-high' && t.category === '利息' && t.amount === hi.interest));
ok('還款有記還本金帳', db.all('transactions').some(t => t.loanId === 'ln-high' && t.category === '還本金' && t.amount === hi.principal));

if (failed) {
  console.log(`\n${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過');
