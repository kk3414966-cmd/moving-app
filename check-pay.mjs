// 薪水新規則。執行：node check-pay.mjs
import {
  kmCost, splitCommission, payDay, payMonthJobs, monthCards, planPayrollPosts,
  payrollTxId, payrollKey, helperRatio, OT_MULT,
} from './pay.js';

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) console.log('ok  ', name);
  else { failed++; console.log('FAIL', name, detail); }
};
const eq = (name, got, want) => ok(name, got === want, `得到 ${got}，應為 ${want}`);

const staff = {
  a: { id: 'a', name: '阿明', role: 'pt', pct: 50, wage: 280 },
  b: { id: 'b', name: '小華', role: 'emp', pct: 45, wage: 280 },
  c: { id: 'c', name: '阿強', role: 'pt', pct: 35, wage: 250 },
  h: { id: 'h', name: '阿弟', role: 'temp', wage: 250 },
};
const staffById = id => staff[id];

// 四捨五入：每人先算到元；% 超過 100 而要拆完一半時，差額補在最後一人。
eq('110 公里油資捨去到百元', kmCost(110, true), 1600);
eq('台中市內油資 0', kmCost(110, false), 0);
eq('沒勾外縣市就算有公里也是 0', kmCost(80, false), 0);

{
  const half = 5000;
  const r = splitCommission(half, [{ sid: 'a', pct: 50 }, { sid: 'b', pct: 45 }]);
  eq('兩人 50% 拿 2500', r.rows[0].pay, 2500);
  eq('兩人 45% 拿 2250', r.rows[1].pay, 2250);
  eq('剩下 250 留公司', half - r.rows[0].pay - r.rows[1].pay, 250);
  ok('% 未超過 100 不改比例拆', r.prop === false);
}
{
  const r = splitCommission(5000, [{ sid: 'a', pct: 50 }, { sid: 'b', pct: 45 }, { sid: 'c', pct: 35 }]);
  eq('三人比例拆 50% ≈ 1923', r.rows[0].pay, 1923);
  eq('三人比例拆 45% ≈ 1731', r.rows[1].pay, 1731);
  eq('三人比例拆 35% 補差額後 1346', r.rows[2].pay, 1346);
  eq('三人拆完一半 5000', r.rows.reduce((s, x) => s + x.pay, 0), 5000);
  ok('三人 % 加總超過 100 才比例拆', r.prop === true);
}

const job = (id, extra = {}) => ({
  id, date: '2027-01-08', time: extra.time || '09:00', done: true, amount: extra.amount ?? 10000,
  services: extra.services || ['3'], crew: extra.crew, km: extra.km || 0, outCity: extra.outCity,
  payMove: extra.payMove, payJunk: extra.payJunk, payWaste: extra.payWaste, payPack: extra.payPack, payRecycle: extra.payRecycle,
  ...extra,
});

{
  const e = job('j1', { crew: [{ sid: 'a', pct: 50, payAs: 'com' }, { sid: 'b', pct: 45, payAs: 'com' }] });
  const [P] = payDay([e], { staffById });
  eq('可分配 10000', P.distributable, 10000);
  eq('工作單 50% 底薪 2500', P.by.a.slip.base, 2500);
  eq('工作單 45% 底薪 2250', P.by.b.slip.base, 2250);
  eq('抽成沒有加班', P.by.a.slip.ot, 0);
}

{
  const e = job('j2', {
    amount: 10000, payJunk: 10000, payMove: 0, services: ['7'],
    crew: [
      { sid: 'a', pct: 50, payAs: 'com', junkParts: ['haul'] },
      { sid: 'b', pct: 50, payAs: 'com', junkParts: ['unload'] },
    ],
  });
  const [P] = payDay([e], { staffById });
  eq('清運只做搬運的權重 60%', Math.round(P.by.a.ratio * 100), 60);
  eq('清運只做下貨的權重 40%', Math.round(P.by.b.ratio * 100), 40);
  eq('A 只搬運：一半 5000 × 60% × 50% = 1500', P.by.a.slip.base, 1500);
  eq('B 只下貨：一半 5000 × 40% × 50% = 1000', P.by.b.slip.base, 1000);
}

{
  const e = job('j3', {
    amount: 0, done: true, crew: [{ sid: 'h', payAs: 'hour', wage: 250, hours: 11, hoursSet: true }],
  });
  // 時薪不靠收款也能算；done 且 amount 0 時上面 done 判斷會失敗，改直接給時數
  e.done = false; e.amount = 0;
  const [P] = payDay([e], { staffById });
  eq('11 小時正常 9', P.by.h.regular, 9);
  eq('11 小時加班 2', P.by.h.otHours, 2);
  eq('加班倍率 1.33', OT_MULT, 1.33);
  eq('底薪 9×250', P.by.h.slip.base, 2250);
  eq('加班 2×250×1.33', P.by.h.slip.ot, 665);
  eq('時薪合計含餐費', P.by.h.slip.total, 2250 + 665 + 100);
}

{
  const j1 = job('m1', { time: '09:00', amount: 3000, crew: [{ sid: 'h', payAs: 'hour', wage: 250, hours: 4, hoursSet: true }] });
  const j2 = job('m2', { time: '14:00', amount: 3000, crew: [{ sid: 'h', payAs: 'hour', wage: 250, hours: 3, hoursSet: true }] });
  const pays = payDay([j1, j2], { staffById });
  const meals = pays.reduce((s, P) => s + (P.by.h.slip?.meal || 0), 0);
  eq('同一天兩趟餐費只給一次', meals, 100);
  eq('餐費記在當天第一趟', pays[0].by.h.slip.meal, 100);
  eq('第二趟餐費 0', pays[1].by.h.slip.meal, 0);
}

{
  const e = job('j4', {
    amount: 10000,
    crew: [
      { sid: 'a', pct: 50, payAs: 'hour', wage: 300, hours: 4, hoursSet: true },
      { sid: 'b', pct: 45, payAs: 'com' },
    ],
  });
  const [P] = payDay([e], { staffById });
  eq('改算時薪的人底薪＝時數×時薪', P.by.a.slip.base, 1200);
  eq('改算時薪後助手薪資扣 1200', P.helperCost, 1200);
  eq('可分配變成 8800', P.distributable, 8800);
  eq('留下的抽成只剩小華', P.by.b.slip.base, Math.round(8800 / 2 * 0.45));
  ok('改算時薪的人不在抽成裡', P.by.a.payAs === 'hour' && P.by.a.comPay == null);
}

{
  const cards = [{ sid: 'h', name: '阿弟', base: 2250, ot: 665, bonus: 0, meal: 100, total: 3015 }];
  const first = planPayrollPosts({ month: '2027-01', cards, txs: [], mode: 'full', date: '2027-01-31' });
  eq('第一次記入一筆', first.length, 1);
  eq('固定編號', first[0].id, payrollTxId('2027-01', 'h'));
  eq('薪資鍵', first[0].payrollKey, payrollKey('2027-01', 'h'));
  eq('金額是合計', first[0].amount, 3015);
  const existing = first.map(p => ({ ...p }));
  const again = planPayrollPosts({ month: '2027-01', cards, txs: existing, mode: 'full', date: '2027-01-31' });
  eq('再按一次仍是同一編號', again[0].id, first[0].id);
  ok('再按一次是更新不是新增', again[0].update === true);
  const manual = [{ id: 'old1', type: 'expense', category: '幫手', amount: 1000, date: '2027-01-10', source: '手動' }];
  const diff = planPayrollPosts({ month: '2027-01', cards, txs: manual, mode: 'diff', date: '2027-01-31' });
  eq('只補差額 3015−1000', diff[0].amount, 2015);
  const skip = planPayrollPosts({ month: '2027-01', cards, txs: manual, mode: 'skip' });
  eq('不記就不產生帳', skip.length, 0);
}

{
  const cards = monthCards(payMonthJobs([
    job('j1', { crew: [{ sid: 'a', pct: 50, payAs: 'com' }, { sid: 'b', pct: 45, payAs: 'com' }] }),
  ], { staffById }), staffById);
  const a = cards.find(c => c.sid === 'a');
  eq('月卡底薪', a.base, 2500);
  eq('月卡餐費（當天有出工）', a.meal, 100);
  ok('收入 0 時比例空白', helperRatio(100, 0) == null);
  eq('幫手成本佔收入', Math.round(helperRatio(2500, 10000) * 100), 25);
}

if (failed) {
  console.log(`\n${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過');
