// 檢查 Gmail 帳單匯入：只抓帳單、廣告信不匯、跨年通知可被帳單取代、分期改記帳單月、去重時留下卡片紀錄。
// 執行：node check-import.mjs
import {
  STATEMENT_QUERY, shouldImportMail, isPromoMail, ymdWithMailYear, fixNotifyDates,
  dateInRange, notifyIdsToReplace, fixInstallmentDates, prepareImportedItems, isAdSpend,
} from './gmail.js';
import { findDuplicate, weakerMatches } from './ledger.js';
import { DEFAULT_CATEGORIES } from './parser.js';

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) console.log('ok  ', name);
  else { failed++; console.log('FAIL', name, detail); }
};

// ---- 1. 聯邦：只抓帳單；12 月通知若在 1 月才處理，年份跟寄信日，帳單也能換掉記成隔年的通知 ----
ok('聯邦搜尋不再抓消費通知', !/消費通知/.test(STATEMENT_QUERY.聯邦) && /信用卡電子帳單/.test(STATEMENT_QUERY.聯邦));
ok('聯邦消費通知信不匯入', !shouldImportMail('聯邦銀行信用卡消費通知', false));
ok('聯邦電子帳單要匯入', shouldImportMail('聯邦銀行信用卡電子帳單', true));

const ubNotify = `聯邦銀行信用卡消費通知
消費日期：12/01-10:12
商店名稱：全聯福利中心
消費金額：NT$1,280`;
const aiGuessed2027 = [{ date: '2027-12-01', amount: 1280, note: '全聯福利中心' }];
const fixed = fixNotifyDates(aiGuessed2027, ubNotify, '2026-12-01');
ok('12/01 通知在 2027-01-01 匯入仍記 2026-12-01', fixed[0].date === '2026-12-01', fixed[0].date);
ok('年份取自信件寄出日，不是今天', ymdWithMailYear(12, 1, '2026-12-01') === '2026-12-01');

const statementPeriod = { from: '2026-11-20', to: '2026-12-19' };
ok('記成 2027-12-01 的通知仍算在 2026/11/20–12/19 帳單期間', dateInRange('2027-12-01', statementPeriod.from, statementPeriod.to));
ok('11/23 大溪通知在上期帳單期間內', dateInRange('2026-11-23', '2026-11-01', '2026-11-30'));

const existing = [
  { id: 'n1', source: 'Gmail', account: '聯邦', date: '2027-12-01', amount: 1280, externalId: 'aaa#notify#0' },
  { id: 'n2', source: 'Gmail', account: '聯邦', date: '2026-11-23', amount: 560, note: '大溪', externalId: 'bbb#notify#0' },
  { id: 's1', source: 'Gmail', account: '聯邦', date: '2026-12-01', amount: 1280, externalId: 'ccc#statement#0' },
];
const replaceDec = notifyIdsToReplace(existing, '聯邦', '2026-11-20', '2026-12-19');
ok('12 月帳單會取代跨年記錯的通知', replaceDec.includes('n1'), replaceDec.join(','));
ok('12 月帳單也會取代期間內的 11/23 通知', replaceDec.includes('n2'), replaceDec.join(','));
ok('已存在的帳單明細不會被當成通知刪掉', !replaceDec.includes('s1'));

// ---- 2. 匯豐：廣告信不當消費；真的帳單才匯 ----
ok('匯豐搜尋不再抓消費通知', !/消費通知/.test(STATEMENT_QUERY.匯豐) && /信用卡帳單/.test(STATEMENT_QUERY.匯豐));
const promoSub = '匯豐卡消費通知，線上分期好匯分';
ok('匯豐分期廣告信是廣告', isPromoMail(promoSub));
ok('匯豐分期廣告信不匯入', !shouldImportMail(promoSub, false));
ok('匯豐真的消費通知也不再匯入（改以帳單為準）', !shouldImportMail('匯豐信用卡消費通知', false));
ok('匯豐信用卡帳單要匯入', shouldImportMail('匯豐信用卡帳單', false));

const shopeeNotify = { id: 'h1', source: 'Gmail', account: '匯豐', date: '2026-12-27', amount: 8459, type: 'expense', externalId: 'n#notify#0' };
const shopeeStmt = { source: 'Gmail', account: '匯豐', date: '2026-12-27', amount: 8459, type: 'expense', externalId: 's#statement#0' };
ok('同一筆蝦皮 8459 再匯帳單會被當成重複', findDuplicate(shopeeStmt, new Set(), [shopeeNotify]));
ok('帳單取代通知後，同一筆不會再被舊通知擋住', !findDuplicate(shopeeStmt, new Set(['h1']), [shopeeNotify]));

// ---- 3. 台新分期：原始消費日 2026-09-16，12 月帳單要記在 12 月 ----
const taishinText = `台新銀行信用卡電子帳單
結帳日：2026/12/12
消費日    說明              金額
2026/09/16  桃桃喜  分期 04/04   1,250
2026/12/03  全聯              680
本期應繳總額 1,930`;
const parsed = [
  { date: '2026-09-16', amount: 1250, note: '桃桃喜', type: 'expense', account: '台新' },
  { date: '2026-12-03', amount: 680, note: '全聯', type: 'expense', account: '台新' },
];
const dated = fixInstallmentDates(parsed, taishinText, '台新銀行2026年12月信用卡電子帳單', '2026-12-14');
ok('台新 12 月帳單的桃桃喜分期改記結帳日', dated[0].date === '2026-12-12', dated[0].date);
ok('一般消費日期不動', dated[1].date === '2026-12-03', dated[1].date);
ok('分期出現在請款的 12 月', dated[0].date.slice(0, 7) === '2026-12');

const oct = fixInstallmentDates(
  [{ date: '2026-09-16', amount: 1250, note: '桃桃喜 分期 02/04' }],
  '結帳日：2026/10/12\n2026/09/16 桃桃喜 分期 02/04 1250',
  '台新銀行2026年10月信用卡電子帳單',
  '2026-10-14',
);
ok('同一筆分期在 10 月帳單記在 10 月', oct[0].date === '2026-10-12', oct[0].date);

// ---- 去重：卡片紀錄優先於手動現金、雲端發票 ----
const card = { source: 'Gmail', account: '聯邦', date: '2026-12-05', amount: 300, type: 'expense' };
const cash = { id: 'c1', source: '手動', account: '現金', date: '2026-12-05', amount: 300, type: 'expense' };
const invoice = { id: 'e1', source: '雲端發票', account: '現金', date: '2026-12-06', amount: 300, type: 'expense' };
const otherCard = { id: 'g1', source: 'Gmail', account: '聯邦', date: '2026-12-05', amount: 300, type: 'expense' };
ok('手動現金不會讓卡片匯入被當成重複而略過', !findDuplicate(card, new Set(), [cash]));
ok('雲端發票不會讓卡片匯入被當成重複而略過', !findDuplicate(card, new Set(), [invoice]));
ok('已有同卡 Gmail 紀錄仍算重複', findDuplicate(card, new Set(), [otherCard]));
ok('匯入卡片時會挑出要換掉的手動現金', weakerMatches(card, [cash]).map(t => t.id).join() === 'c1');
ok('匯入卡片時會挑出要換掉的雲端發票', weakerMatches(card, [invoice]).map(t => t.id).join() === 'e1');

// ---- 4. 商家名稱與分類：國別代碼不夠、Google 不等於廣告費、判斷不了就待確認 ----
const importCats = [
  ...DEFAULT_CATEGORIES,
  { name: '廣告費', kind: 'expense', work: true, keywords: ['Google'] },
];
const hsbcStmt = `匯豐信用卡帳單
消費日  商店名稱                         消費地  金額
2026/12/04  TAOBAO 125 LONDON              GBR    134
2026/12/12  TAOBAO 125 LONDON              GBR    1,230
2026/12/15  TAOBAO 125 LONDON              GBR    4,530
2026/12/06  高鐵智慧型手機 Google TAIPEI           765
2026/12/22  FACEBK *RT2RAMJZU4                    1,245
2026/12/18  GOOGLE*ADS 1234567890                 2,000
2026/12/20  UNKNOWN SHOP XYZ                      888`;
const claudeGuess = [
  { date: '2026-12-04', amount: 134, merchant: 'GBR', title: 'GBR', category: '廣告費', type: 'expense' },
  { date: '2026-12-12', amount: 1230, merchant: 'GBR', title: 'GBR', category: '廣告費', type: 'expense' },
  { date: '2026-12-15', amount: 4530, merchant: 'GBR', title: 'GBR', category: '廣告費', type: 'expense' },
  { date: '2026-12-06', amount: 765, merchant: '高鐵智慧型手機 Google TAIPEI', title: '高鐵智慧型手機 Google TAIPEI', category: '廣告費', type: 'expense' },
  { date: '2026-12-22', amount: 1245, merchant: 'FACEBK', title: 'FACEBK', category: '搬家', type: 'expense' },
  { date: '2026-12-18', amount: 2000, merchant: 'GOOGLE*ADS', title: 'GOOGLE*ADS 1234567890', category: '其他支出', type: 'expense' },
  { date: '2026-12-20', amount: 888, merchant: 'UNKNOWN SHOP XYZ', title: 'UNKNOWN SHOP XYZ', category: '其他支出', type: 'expense' },
];
const prepared = prepareImportedItems(claudeGuess, hsbcStmt, importCats);
ok('12/04 GBR 134 補回淘寶店名', /TAOBAO/i.test(prepared[0].note) && prepared[0].note !== 'GBR', prepared[0].note);
ok('12/12 GBR 1230 補回淘寶店名', /TAOBAO/i.test(prepared[1].note) && prepared[1].note !== 'GBR', prepared[1].note);
ok('12/15 GBR 4530 補回淘寶店名', /TAOBAO/i.test(prepared[2].note) && prepared[2].note !== 'GBR', prepared[2].note);
ok('淘寶 GBR 134 不因 Google 關鍵字變廣告費', prepared[0].category !== '廣告費', prepared[0].category);
ok('淘寶不明分類標待確認', prepared[0].category === '待確認', prepared[0].category);
ok('高鐵 Google TAIPEI 不是廣告費', prepared[3].category !== '廣告費', prepared[3].category);
ok('高鐵消費歸交通', prepared[3].category === '交通', prepared[3].category);
ok('高鐵備註保留完整說明', /高鐵/.test(prepared[3].note) && /Google/.test(prepared[3].note), prepared[3].note);
ok('FACEBK 1245 歸廣告費', prepared[4].category === '廣告費', prepared[4].category);
ok('FACEBK 備註看得到店名', /FACEBK/i.test(prepared[4].note), prepared[4].note);
ok('GOOGLE*ADS 歸廣告費', prepared[5].category === '廣告費', prepared[5].category);
ok('不明商家標待確認', prepared[6].category === '待確認', prepared[6].category);
ok('單有 Google 不算廣告', !isAdSpend('高鐵智慧型手機 Google TAIPEI') && !isAdSpend('Google Pay') && !isAdSpend('GOOGLE PLAY'));
ok('GOOGLE*ADS 與 FACEBK 算廣告', isAdSpend('GOOGLE*ADS 123') && isAdSpend('FACEBK *RT2RAMJZU4'));
ok('國外消費 memo 留下帳單原文', prepared[0].memo.includes('2026/12/04') && /TAOBAO/i.test(prepared[0].memo) && prepared[0].memo.includes('GBR') && prepared[0].memo.includes('134'), prepared[0].memo);

// ---- 5. 每一筆都把帳單原文寫進 memo：國內消費、分期 ----
const domesticStmt = `台新銀行信用卡電子帳單
結帳日：2026/12/12
消費日    說明              金額
2026/12/03  全聯福利中心              680
2026/12/06  高鐵智慧型手機 Google TAIPEI  765`;
const domestic = prepareImportedItems(
  [{ date: '2026-12-03', amount: 680, merchant: '全聯', title: '全聯', note: '全聯', type: 'expense' }],
  domesticStmt, importCats,
);
ok('國內消費 note 維持短店名', domestic[0].note === '全聯' || domestic[0].note.includes('全聯'), domestic[0].note);
ok('國內消費 memo 有完整帳單原文', domestic[0].memo.includes('2026/12/03') && domestic[0].memo.includes('全聯福利中心') && domestic[0].memo.includes('680'), domestic[0].memo);

const instStmt = `台新銀行信用卡電子帳單
結帳日：2026/12/12
消費日    說明              金額
2026/09/16  桃桃喜  分期 04/04   1,250
2026/12/03  全聯              680`;
const instDated = fixInstallmentDates(
  [{ date: '2026-09-16', amount: 1250, merchant: '桃桃喜', title: '桃桃喜', note: '桃桃喜', type: 'expense', account: '台新' }],
  instStmt, '台新銀行2026年12月信用卡電子帳單', '2026-12-14',
);
const instPrep = prepareImportedItems(instDated, instStmt, importCats);
ok('分期改記帳單月後 memo 仍留原始消費那一行', instPrep[0].date === '2026-12-12' && instPrep[0].memo.includes('2026/09/16') && instPrep[0].memo.includes('桃桃喜') && /分期/.test(instPrep[0].memo) && /1,?250/.test(instPrep[0].memo) && !/結帳日/.test(instPrep[0].memo), `${instPrep[0].date}｜${instPrep[0].memo}`);
const instAgain = prepareImportedItems(instPrep, instStmt, importCats);
ok('memo 已有帳單原文就不重複貼', instAgain[0].memo === instPrep[0].memo, instAgain[0].memo);

if (failed) {
  console.log(`\n${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過');
