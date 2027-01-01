// 打卡完成 → 工作清單顯示已完成；重設後不再是已完成。清空的抵達／完成不會被打卡時間填回。
// 執行：node check-reset-ack.mjs
const mem = {};
globalThis.localStorage = {
  getItem: k => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: k => { delete mem[k]; },
};
globalThis.location = { search: '?local', origin: 'http://local', pathname: '/' };
globalThis.window = { addEventListener() {} };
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
const S = await import('./staff.js');
const { hoursOfCrew } = await import('./pay.js');

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) console.log('ok  ', name);
  else { failed++; console.log('FAIL', name, detail); }
};
const eq = (name, got, want) => ok(name, got === want, `得到 ${JSON.stringify(got)}，應為 ${JSON.stringify(want)}`);

await db.init();
S.initStaff({ openModal() {}, closeModal() {}, toast() {}, render() {}, modalHead: t => t });

const boss = { id: 'boss', name: '老闆', role: 'emp', token: 'tok-boss', tier: '師傅', pct: 50, wage: 280 };
const helper = { id: 'h1', name: '翁邵丞', role: 'pt', token: 'tok-h1', tier: '半師', pct: 45, wage: 280 };
const other = { id: 'h2', name: '小華', role: 'pt', token: 'tok-h2', tier: '菜鳥', pct: 35, wage: 250 };
await db.add('settings', { id: 'main', staff: [boss, helper, other] });

const sun = await db.add('events', {
  id: 'job-sun', type: 'job', title: '週日工作', date: '2027-01-03', time: '08:00',
  done: false, amount: 0, from: '西屯', to: '北屯', client: '王先生',
  crew: [
    { sid: 'h1', pct: 45, payAs: 'com', clockIn: '', clockOut: '' },
    { sid: 'boss', pct: 50, payAs: 'com', clockIn: '', clockOut: '' },
  ],
});
const otherJob = await db.add('events', {
  id: 'job-mon', type: 'job', title: '週一工作', date: '2027-01-04', time: '09:00',
  done: false, amount: 0, from: '北區', to: '西屯',
  crew: [{ sid: 'h2', pct: 35, payAs: 'com', clockIn: '', clockOut: '' }],
});

const punch = (start, end) => ({
  got: '2027-01-03T00:00:00.000Z',
  depart: '2027-01-03T00:10:00.000Z',
  start, end,
  loc: { start: { lat: 24.1, lng: 120.6 }, end: { lat: 24.2, lng: 120.7 } },
  photos: { before: 1, after: 1 },
});
await db.setBoard(helper.token, {
  ownerUid: 'local', name: helper.name, acks: {
    [sun.id]: punch('2027-01-03T00:00:00.000Z', '2027-01-03T09:00:00.000Z'),
  },
});
await db.setBoard(boss.token, {
  ownerUid: 'local', name: boss.name, acks: {
    [sun.id]: punch('2027-01-03T00:05:00.000Z', '2027-01-03T09:05:00.000Z'),
  },
});
await db.setBoard(other.token, {
  ownerUid: 'local', name: other.name, acks: {
    [otherJob.id]: { got: '2027-01-04T01:00:00.000Z', start: '2027-01-04T01:10:00.000Z', end: '2027-01-04T04:00:00.000Z' },
    [sun.id]: { got: '2027-01-03T00:00:00.000Z', end: '2027-01-03T09:00:00.000Z' },
  },
});

eq('兩人都按完成時清單是已完成', S.chipOf(db.get('events', sun.id))[0], '已完成');
ok('重設前翁邵丞有完成時間', !!db.boardGet(helper.token).acks[sun.id].end);

const resetOk = await S.resetHelperAck(helper.id, sun.id);
ok('重設成功', resetOk);
const after = db.boardGet(helper.token).acks[sun.id];
ok('重設後沒有完成', !after.end);
ok('重設後沒有抵達', !after.start);
ok('重設後沒有出發', !after.depart);
ok('重設後沒有位置', !after.loc);
ok('收到留著', !!after.got);
eq('照片張數留著', after.photos?.after, 1);
ok('清單不再是已完成', S.chipOf(db.get('events', sun.id))[0] !== '已完成', S.chipOf(db.get('events', sun.id))[0]);
eq('另一人同一趟打卡還在', db.boardGet(boss.token).acks[sun.id].end, '2027-01-03T09:05:00.000Z');
eq('同一人另一趟沒被這次重設動到（小華週日）', db.boardGet(other.token).acks[sun.id].end, '2027-01-03T09:00:00.000Z');
eq('另一趟工作打卡還在', db.boardGet(other.token).acks[otherJob.id].end, '2027-01-04T04:00:00.000Z');
eq('重設的人工作單完成時間已清空', db.get('events', sun.id).crew.find(c => c.sid === 'h1').clockOut, null);
eq('另一人工作單時間沒動', db.get('events', sun.id).crew.find(c => c.sid === 'boss').clockOut, '');

eq('清空後畫面不帶入打卡完成', S.clockShow(null, '2027-01-03T09:00:00.000Z'), '');
eq('沒清空時仍可帶入打卡完成', S.clockShow('', '2027-01-03T09:00:00.000Z'), '2027-01-03T09:00:00.000Z');
eq('空白存成清空', S.clockSave('2027-01-03', ''), null);
ok('有填就存成時間', !!S.clockSave('2027-01-03', '17:00'));

const clearedHours = hoursOfCrew(
  { clockIn: null, clockOut: null },
  { start: '2027-01-03T00:00:00.000Z', end: '2027-01-03T09:00:00.000Z' },
);
eq('清空後時數不再用打卡', clearedHours, 0);
const keptHours = hoursOfCrew(
  { clockIn: '', clockOut: '' },
  { start: '2027-01-03T00:00:00.000Z', end: '2027-01-03T09:00:00.000Z' },
);
eq('沒清空時時數仍可用打卡', keptHours, 9);

if (failed) {
  console.log(`\n${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過');
