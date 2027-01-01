// 完成 → 取消完成：狀態回到原本、只拿掉自動收入、自己記的收入留下、再完成只會有一筆收入。
// 執行：node check-undo-done.mjs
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
const snap = () => JSON.stringify({
  events: db.all('events').map(e => ({ id: e.id, done: !!e.done, amount: +e.amount || 0, title: e.title, date: e.date, time: e.time || '', type: e.type })).sort((a, b) => a.id.localeCompare(b.id)),
  txs: db.all('transactions').map(t => ({ id: t.id, type: t.type, amount: +t.amount || 0, category: t.category, eventId: t.eventId || '', note: t.note || '', source: t.source || '' })).sort((a, b) => a.id.localeCompare(b.id)),
});

await db.init();
await L.seed();

const job = await db.add('events', {
  id: 'job-sun', type: 'job', title: '03.西屯北屯0.3 王先生 賴', date: '2027-01-03', time: '09:00',
  endTime: '12:00', allDay: false, done: false, amount: 0, truck: '3.5', services: ['3'], from: '西屯', to: '北屯', client: '王先生', source: '手動',
});
await db.add('transactions', {
  id: 'tx-keep', type: 'income', amount: 800, category: '其他收入', work: false, biz: '私', account: '現金',
  date: '2027-01-03', time: '18:00', note: '賣紙箱', source: '手動',
});
await db.add('transactions', {
  id: 'tx-manual-job', type: 'income', amount: 200, category: '二手家具賣出', work: true, biz: '公', account: '現金',
  date: '2027-01-03', note: '舊沙發', eventId: job.id, source: '手動',
});

const before = snap();
await L.completeJob(job.id, 5000);
const afterDone = db.get('events', job.id);
ok('完成後 done', afterDone.done === true);
eq('完成後實收', +afterDone.amount, 5000);
ok('完成後標題前面有金額', /^\s*\$5000\s/.test(afterDone.title), afterDone.title);
eq('完成後自動收入 1 筆', db.all('transactions').filter(t => t.eventId === job.id && t.category === '搬家').length, 1);

await L.completeJob(job.id, 5000);
eq('再按完成不會多記收入', db.all('transactions').filter(t => t.eventId === job.id && t.category === '搬家').length, 1);

await db.add('transactions', {
  id: 'pay-2027-01-boss', type: 'expense', amount: 3000, category: '幫手', work: true, biz: '公', account: '現金',
  date: '2027-01-28', note: '老闆 2027-01 薪水', source: '薪資', payrollKey: '薪資|2027-01|boss', staffId: 'boss',
});
ok('薪水已記入帳本時會警告', L.payrollPostedForJob(db.get('events', job.id)));
ok('確認文字有講薪水不會刪', /不會刪那筆薪水/.test(L.undoDonePrompt(db.get('events', job.id))));

const undo = await L.undoJobDone(job.id);
ok('取消完成成功', undo.ok);
ok('取消完成有警告薪水', undo.payrollWarned);
const undone = db.get('events', job.id);
ok('取消後未完成', undone.done === false);
eq('取消後金額歸零', +undone.amount, 0);
eq('取消後標題回到原本', undone.title, '03.西屯北屯0.3 王先生 賴');
eq('自動收入已拿掉', db.all('transactions').filter(t => t.eventId === job.id && t.category === '搬家').length, 0);
ok('自己記的其他收入還在', !!db.get('transactions', 'tx-keep'));
ok('連著這趟但不是完成自動記的收入還在', !!db.get('transactions', 'tx-manual-job'));
ok('已記入帳本的薪水還在', !!db.get('transactions', 'pay-2027-01-boss'));

await db.remove('transactions', 'pay-2027-01-boss');
eq('取消完成後（不含後來才記的薪水）狀態回到完成前', snap(), before);

await L.completeJob(job.id, 5000);
eq('再完成只會有一筆自動收入', db.all('transactions').filter(t => t.eventId === job.id && t.category === '搬家').length, 1);
await L.completeJob(job.id, 5200);
eq('改金額再完成仍只有一筆自動收入', db.all('transactions').filter(t => t.eventId === job.id && t.category === '搬家').length, 1);
eq('再完成後實收有更新', +db.get('events', job.id).amount, 5200);

if (failed) {
  console.log(`\n${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過');
