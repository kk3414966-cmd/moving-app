// 報價單分頁：開單、清單、收款帳號、作廢。資料存 Firestore quotes/{代碼}（見 store.js）。
export function mountQuotes(rootEl, api) {

var CUR = 15000;
var NOTICE = [
 '現場物品數量、樓層、電梯、搬運距離和報價不同時，我們會先跟您說明，您同意後才調整；沒有同意不會加價。',
 '日期與時間確認後，我們會保留這個時段。',
 '訂金金額以報價單為準，確認後支付；其餘在完工後以現金或轉帳付清。',
 '搬家日三天前取消，訂金全額退還；三天內取消，會扣除已安排的人力費用（金額會先跟您說明）。',
 '搬運中如有物品損壞，我們會當場跟您確認、說明並協商處理。',
 '易碎、貴重物品請自行收好或事先告知。',
 '電梯故障等無法預期的狀況，我們會當場說明並討論怎麼處理。',
 '行程如有變動，請在 LINE 通知我們。'
];
var DEFAULT_DEFS = [
 {id:'move',name:'搬運',type:'truck'},
 {id:'pack',name:'打包',type:'time',box:'pack'},
 {id:'place',name:'歸位',type:'time',box:'place'},
 {id:'furn',name:'家具拆裝',type:'lines'},
 {id:'junk',name:'清運',type:'lines'},
 {id:'clean',name:'清潔',type:'lines'},
 {id:'store',name:'倉儲',type:'lines'},
 {id:'other',name:'其他',type:'lines'}
];
var TYPES = {truck:'每車價格 × 車趟',time:'按時間（基本價／小時）',lines:'可輸入細項',flat:'單一金額'};
var defs = JSON.parse(JSON.stringify(DEFAULT_DEFS));
function loadDefs(){ var d=api.settings().quoteDefs; if(d&&d.length) defs=JSON.parse(JSON.stringify(d)); }
function saveDefs(){ api.saveSettings({quoteDefs:defs}); }
var screen='list', openId=null, draft=null, manage=false, step=1;
var VALID_MS=3*24*3600*1000;
function isExpired(q){ if(q.status==='作廢') return true; if(q.status!=='未確認') return false; var t=Date.parse(q.validFrom||q.createdAt||''); return !isNaN(t)&&Date.now()>t+VALID_MS; }
function validUntil(q){ var t=Date.parse(q.validFrom||q.createdAt||''); if(isNaN(t)) return ''; var d=new Date(t+VALID_MS); return (d.getMonth()+1)+'/'+d.getDate()+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); }
function $(id){return rootEl.querySelector('#'+id)}
function n(v){v=parseInt(String(v||'').replace(/[^0-9]/g,''),10);return isNaN(v)?0:v}
function fm(v){return 'NT$ '+Number(v).toLocaleString('en-US')}
function esc(t){return String(t==null?'':t).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
// 價格可以寫成區間：1000~2000（看現場才能確定）。回傳 {lo,hi}；沒寫區間 hi=0
function rng(v){ var s=String(v==null?'':v).replace(/[,，\s$]/g,''), m=s.match(/^(\d+)[~～\-–—到至](\d*)$/); if(m){ var a=parseInt(m[1],10)||0, b=parseInt(m[2],10)||0; return b>a?{lo:a,hi:b}:{lo:a,hi:0}; } return {lo:n(s),hi:0}; }
function rngD(v){ var s=String(v==null?'':v).replace(/[,，\s]/g,''), m=s.match(/^(\d+(?:\.\d+)?)[~～\-–—到至](\d*(?:\.\d+)?)$/); if(m){ var a=parseFloat(m[1])||0, b=parseFloat(m[2])||0; return b>a?{lo:a,hi:b}:{lo:a,hi:0}; } return {lo:parseFloat(s.replace(/[^0-9.]/g,''))||0,hi:0}; }
function rtxt(lo,hi){ return hi>lo?lo+'~'+hi:(lo?String(lo):''); }
function fr(lo,hi){ return hi>lo?fm(lo)+' ~ '+fm(hi):fm(lo); }
function fq(q){ return fr(Number(q.total)||0,Number(q.totalHi)||0); }
function defaultVal(d){
 if(d.type==='truck') return {truck:5000,trips:1};
 if(d.type==='time') return {price:3000,hrs:2,over:1500,est:2};
 if(d.type==='lines') return {lines:[{n:'',q:'1',p:0}]};
 return {amt:0};
}
function newDraft(){
 var d={raw:'',ctc:'',src:'',name:'',date:'',dateV:'',timeV:'待補',from:'',fromFloor:'',fromElev:'有',to:'',toFloor:'',toElev:'有',on:{},v:{},disc:0,note:''};
 defs.forEach(function(x){d.v[x.id]=defaultVal(x)});
 return d;
}
function ensureV(d){ defs.forEach(function(x){ if(!d.v[x.id]) d.v[x.id]=defaultVal(x); }); }
function addr(a,fl,el){ if(!a) return ''; return a+(fl?' '+fl+' 樓':'')+'（'+el+'電梯）'; }

var SLOTS=['待補','上午','下午','晚上'];
(function(){ for(var h=6;h<=21;h++){ SLOTS.push(String(h).padStart(2,'0')+':00'); SLOTS.push(String(h).padStart(2,'0')+':30'); } })();
function dateText(d){
 var tv=d.timeV||'待補', tt=tv==='待補'?'時間待補':tv;
 if(!d.dateV) return '日期待補'+(tv==='待補'?'':' '+tv);
 var p=d.dateV.split('-'), w='日一二三四五六'[new Date(+p[0],+p[1]-1,+p[2]).getDay()];
 return (+p[1])+'/'+(+p[2])+'（'+w+'） '+tt;
}
function readDateText(txt){
 var t=String(txt||'').replace(/：/g,':'), m=t.match(/(?:(\d{4})[\/\-年])?(\d{1,2})[\/月\-](\d{1,2})/), r={dateV:'',timeV:'待補'};
 if(m){ var now=new Date(), y=+m[1]||now.getFullYear(), mo=+m[2], dd=+m[3];
  if(mo>=1&&mo<=12&&dd>=1&&dd<=31){ if(!m[1]&&new Date(y,mo-1,dd+1)<now) y++; r.dateV=y+'-'+String(mo).padStart(2,'0')+'-'+String(dd).padStart(2,'0'); } }
 var rest=m?t.slice(m.index+m[0].length):t, hh=null, mm='00';
 var a=rest.match(/(\d{1,2}):(\d{2})/), b=rest.match(/(\d{1,2})\s*[點时時]\s*(半|\d{1,2})?/);
 if(a){hh=+a[1];mm=a[2];} else if(b){hh=+b[1]; mm=b[2]==='半'?'30':(b[2]?String(b[2]).padStart(2,'0'):'00');}
 if(hh!==null){ if(/下午|晚上|晚/.test(rest)&&hh<12) hh+=12; var lab=String(hh).padStart(2,'0')+':'+(mm==='00'||mm==='30'?mm:(+mm<15?'00':(+mm<45?'30':'00')));
  if(SLOTS.indexOf(lab)>=0) r.timeV=lab; }
 else if(/上午|早上/.test(rest)) r.timeV='上午'; else if(/下午/.test(rest)) r.timeV='下午'; else if(/晚上/.test(rest)) r.timeV='晚上';
 return r;
}

var CTC_DEF=[{k:'賴',n:'個人LINE'},{k:'粉',n:'粉專'},{k:'L',n:'公司LINE'}];
function ctcList(){ var x=api.settings().contacts; return CTC_DEF.concat(Array.isArray(x)?x:[]); }
function addContact(){ var nm=(prompt('新增聯絡方式（你在哪裡回客人，例如：IG、電話、Messenger）')||'').trim(); if(!nm) return ''; var k=(prompt('標題裡要用哪一個字代表它？（1～2 個字，例如：電）')||'').trim(); if(!k||k.length>2||/[\s.\d]/.test(k)){ alert2('代號要 1～2 個字，不能有數字、空格或句點'); return ''; } var l=ctcList(); for(var i=0;i<l.length;i++) if(l[i].k===k){ alert2('「'+k+'」已經被用了'); return ''; } var cur=api.settings().contacts; cur=Array.isArray(cur)?cur.slice():[]; cur.push({k:k,n:nm}); api.saveSettings({contacts:cur}); return k; }
function tailOf(c,r){ return (c||'')+(r?'.'+r:''); }
// 來源選項＝行事曆的「客源」項目（設定→客源項目），兩邊是同一份。標題裡寫代號字（沒有代號字就寫客源全名）。
var LEAD_MAP_DEF={'地':'Google 地圖','回':'回頭客','粉':'粉專'};
function leadMapQ(){ return api.settings().leadMap||LEAD_MAP_DEF; }
function leadNames(){ return api.leads(); }
function tokenOf(name){ var m=leadMapQ(); for(var k in m) if(m[k]===name) return k; return String(name).replace(/\s+/g,''); }
function nameOfTok(t){ var m=leadMapQ(); if(m[t]) return m[t]; var ls=leadNames(); for(var i=0;i<ls.length;i++) if(tokenOf(ls[i])===t) return ls[i]; return t; }
function srcList(){ return leadNames().map(tokenOf); }
var COUNTIES=['新北','台北','桃園','台中','台南','高雄','基隆','新竹','苗栗','彰化','南投','雲林','嘉義','屏東','宜蘭','花蓮','台東','澎湖','金門','連江'];
var TC_AREAS=['中區','東區','南區','西區','北區','北屯','西屯','南屯','太平','大里','霧峰','烏日','豐原','后里','石岡','東勢','和平','新社','潭子','大雅','神岡','大肚','沙鹿','龍井','梧棲','清水','大甲','外埔','大安'];
function countyOf(a){
 var t=String(a||'').replace(/臺/g,'台');
 for(var i=0;i<COUNTIES.length;i++){ var k=COUNTIES[i], j=t.indexOf(k); if(j>=0){ var suf=t.charAt(j+k.length); return k+((k==='新竹'||k==='嘉義')&&(suf==='縣'||suf==='市')?suf:''); } }
 for(var m=0;m<TC_AREAS.length;m++){ var ar=TC_AREAS[m]; if(ar.length===2&&ar.charAt(1)!=='區'? t.indexOf(ar)>=0 : t.indexOf(ar)>=0) return '台中'; }
 return '';
}
function areaOf(a){
 var t=String(a||'').replace(/臺/g,'台').replace(/^\s*[一-龥]{2,3}[縣市]/,''), m=t.match(/([一-龥]{1,3}?)([區鄉鎮])/);
 if(m) return m[1].length===1?m[1]+m[2]:m[1];
 for(var i=0;i<TC_AREAS.length;i++){ if(t.indexOf(TC_AREAS[i])>=0) return TC_AREAS[i]; }
 return '';
}
function buildTitle(d,noTail){
 var dg={}, texts=[], mv=null;
 defs.forEach(function(x){
  if(!d.on[x.id]) return;
  if(x.id==='move'){ dg['3']=1; mv=d.v[x.id]; if(!(mv.trips>0&&mv.trips<1)) dg['0']=1; }
  else if(x.id==='pack') dg['8']=1; else if(x.id==='place') dg['9']=1; else if(x.id==='junk') dg['7']=1;
  else texts.push({furn:'拆',clean:'清',store:'倉'}[x.id]||String(x.name||'').charAt(0)); // 沒代號的項目：拆／清／倉（自訂項目取第一個字），寫在代號後面、點之前
 });
 var ca=countyOf(d.from), cb=countyOf(d.to); if(ca&&cb&&ca!==cb) dg['6']=1;
 var a1=areaOf(d.from)||ca.replace(/[縣市]$/,''), a2=areaOf(d.to)||cb.replace(/[縣市]$/,'');
 var ff=d.fromElev==='有'?'0':String(d.fromFloor||''), tf=d.toElev==='有'?'0':String(d.toFloor||''); // 有電梯一律寫 0，沒電梯寫樓層
 var code=Object.keys(dg).sort().join('');
 var head='';
 var tx=texts.join(''); if(code||tx){ head=(mv&&mv.trips>1?mv.trips+'×':'')+code+tx+'.'+a1+a2+(ff!==''&&tf!==''?ff+'.'+tf:''); }
 var parts=[/^\d{2}:\d{2}$/.test(d.timeV||'')?'':'(待確)', head, d.name.trim()].concat([noTail?'':tailOf(d.ctc,d.src)]).filter(Boolean);
 return parts.join(' ');
}
function qty(l){ var t=String(l.q==null?'':l.q).trim(); return /^\d+$/.test(t)?parseInt(t,10):1; }
function itemSub(k,v){ var o={},vv={}; o[k]=1; vv[k]=v; var it=calcItems({on:o,v:vv})[0]; return fr(it.amt,it.amtHi||0); }
function calcItems(d){
 var out=[];
 defs.forEach(function(x){
  if(!d.on[x.id]) return;
  var v=d.v[x.id];
  if(x.type==='truck'){ var tHi=v.truckHi>v.truck?v.truckHi:v.truck, nHi=v.tripsHi>v.trips?v.tripsHi:v.trips, tl=Math.round(v.truck*v.trips), th=Math.round(tHi*nHi);
   var ti={id:x.id,name:x.name,sub:'每車 '+fr(v.truck,v.truckHi||0)+' × 預估 '+rtxt(v.trips,v.tripsHi||0)+' 車（實際車趟數當天看現場確認）',amt:tl}; if(th>tl) ti.amtHi=th; out.push(ti); }
  else if(x.type==='time'){
   var eHi=v.estHi>v.est?v.estHi:v.est, pHi2=v.priceHi>v.price?v.priceHi:v.price;
   var extra=v.est>v.hrs?Math.ceil(v.est-v.hrs)*v.over:0, extraHi=eHi>v.hrs?Math.ceil(eHi-v.hrs)*v.over:0;
   var tm={id:x.id,name:x.name,sub:fr(v.price,v.priceHi||0)+'／'+v.hrs+' 小時，超過每小時 '+fm(v.over).replace('NT$ ','')+(eHi>v.hrs?'；預估 '+rtxt(v.est,v.estHi||0)+' 小時，含超時 '+fr(extra,extraHi):''),amt:v.price+extra}; if(pHi2+extraHi>tm.amt) tm.amtHi=pHi2+extraHi; out.push(tm);
  } else if(x.type==='lines'){
   var ls=v.lines.filter(function(l){return l.n.trim()||l.p}), sum=0, sumHi=0;
   ls.forEach(function(l){ var hi=l.pHi>l.p?l.pHi:l.p; sum+=qty(l)*l.p; sumHi+=qty(l)*hi; });
   var it={id:x.id,name:x.name,sub:'',lines:ls.map(function(l){ var o={n:l.n||'（未命名）',q:l.q,p:l.p}; if(l.pHi>l.p) o.pHi=l.pHi; return o; }),amt:sum};
   if(sumHi>sum) it.amtHi=sumHi;
   out.push(it);
  } else { var fl={id:x.id,name:x.name,sub:'',amt:v.amt}; if(v.amtHi>v.amt) fl.amtHi=v.amtHi; out.push(fl); }
 });
 return out;
}
// 訂金約 10%，並讓尾款盡量是整數（現場收現金不用找零）：
// 先試尾款＝最接近 90% 的整千；若訂金會低於 5% 或高於 15%（小單），改試整 500；
// 還是不行，訂金改成 10% 捨去到整百。最後訂金最低 $500（總價不足 500 時就是總價）。
function depFor(total){ var d=depRaw(total); return Math.min(total,Math.max(500,d)); } // 訂金最低 500（老闆 12/10）
function depRaw(total){
 var raw=Math.round(total*0.1), steps=[1000,500];
 for(var i=0;i<steps.length;i++){
  var tail=Math.round(total*0.9/steps[i])*steps[i], dep=total-tail;
  if(tail>0 && dep>=total*0.05 && dep<=total*0.15) return dep;
 }
 var d100=Math.floor(raw/100)*100; return d100>0?d100:raw;
}
function totals(d){
 var items=calcItems(d), sub=0, subHi=0; items.forEach(function(i){sub+=i.amt; subHi+=(i.amtHi>i.amt?i.amtHi:i.amt)});
 var disc=Math.min(d.disc,sub), total=sub-disc, totalHi=subHi-disc;
 return {items:items,sub:sub,subHi:subHi>sub?subHi:0,disc:disc,total:total,totalHi:totalHi>total?totalHi:0,dep:depFor(total)};
}
function boxesFor(d){
 var out=[];
 defs.forEach(function(x){
  if(!d.on[x.id]||!x.box) return; var v=d.v[x.id];
  var money=fr(v.price,v.priceHi||0)+'／'+v.hrs+' 小時；超過時間每小時 '+fm(v.over)+'。';
  if(x.box==='pack') out.push({t:'代客包裝',h:money+'<br>・不用事先準備包材，我們自備包材到府<br>・到府後依物品狀況分類、包裝<br>・您只要告訴我們哪些東西要帶走<br>・物品較多可先傳照片，先評估大約需要的時間'});
  if(x.box==='place') out.push({t:'歸位',h:'搬到新家後，依您指定的位置協助擺放家具、拆箱，並把物品放回櫃子、衣櫃與廚房。<br>・費用：'+money+'做完為止<br>・請當天在現場告訴我們每樣東西要放哪裡<br>・不含組裝以外的裝潢、清潔、擦拭與接水電瓦斯'});
 });
 return out;
}

/* ---------- 貼上資料自動填入 ---------- */
function parsePaste(txt){
 var d=draft, got=[], miss=[], hints=[];
 var lines=txt.replace(/\r/g,'').split('\n').map(function(x){return x.trim()});
 function lab(res){
  for(var i=0;i<lines.length;i++){
   for(var r=0;r<res.length;r++){
    var m=lines[i].match(new RegExp('(?:^|[①②③④⑤⑥⑦⑧⑨\\d\\.\\s])\\s*(?:'+res[r]+')[^：:\\n]{0,12}[:：]\\s*(.*)$'));
    if(m){ var v=m[1].trim().replace(/^[（(][^）)]*[）)]\s*/,''); if(v) return v; for(var j=i+1;j<lines.length;j++){ if(lines[j]){ if(/[:：]\s*$/.test(lines[j])||/^[①②③④⑤⑥]/.test(lines[j])) return ''; return lines[j]; } } return ''; }
   }
  } return '';
 }
 function elev(t){ if(!t) return ''; if(/無電梯|沒電梯|沒有電梯/.test(t)) return '無'; if(/電梯|^有/.test(t)) return '有'; if(/^無|^沒/.test(t)) return '無'; return ''; }
 function floorOf(t){ var m=t.match(/(\d{1,2})\s*(?:樓|F|f)/); return m?m[1]:''; }
 function clean(t){ return t.replace(/[（(][^）)]*電梯[^）)]*[）)]/g,'').replace(/\s+/g,' ').trim(); }
 var name='',date='',from='',to='',fF='',tF='',fE='',tE='';
 var route=lab(['路線']);
 if(route){
  var parts=route.split(/→|->|＞|>/); var rf=(parts[0]||'').replace(/，?\s*約\s*[\d.]+\s*公里.*$/,''), rt=(parts[1]||'').replace(/，?\s*約\s*[\d.]+\s*公里.*$/,'');
  from=clean(rf); to=clean(rt); fE=elev(rf); tE=elev(rt); fF=floorOf(rf); tF=floorOf(rt);
 }
 if(!from){ var f1=lab(['舊家區域／地址','舊家區域/地址','舊址','舊家','舊居','搬出地址','搬出','現址','原址','出發地']); if(f1){var fp=f1.split('｜'); from=clean(fp[0]); fE=fE||elev(fp[1]||f1); fF=fF||floorOf(fp[1]||f1);} }
 if(!to){ var t1=lab(['新家區域／地址','新家區域/地址','新址','新家','新居','搬入地址','搬入','搬到','目的地']); if(t1){var tp=t1.split('｜'); to=clean(tp[0]); tE=tE||elev(tp[1]||t1); tF=tF||floorOf(tp[1]||t1);} }
 var f2=lab(['舊家樓層','舊址樓層']); if(f2){ fE=elev(f2)||fE; fF=floorOf(f2)||fF; }
 var t2=lab(['新家樓層','新址樓層']); if(t2){ tE=elev(t2)||tE; tF=floorOf(t2)||tF; }
 name=lab(['客人','客戶','姓名','聯絡人','稱呼','名字']);
 if(!name){ var m0=txt.match(/([一-龥]{1,3}(?:小姐|先生|太太|媽媽|老闆))/); if(m0) name=m0[1]; }
 if(!name){ for(var k=0;k<lines.length;k++){ var m1=lines[k].match(/^([^\s　：:【】]{1,6})[\s　]+\d{6,}/); if(m1){name=m1[1];break;} } }
 date=lab(['日期時間','搬家日期','搬家時間','搬家日','日期','時間']);
 if(!date){ var m2=txt.match(/(\d{1,2}[\/月]\d{1,2}[日號]?[^\n，,]{0,14})/); if(m2) date=m2[1].trim(); }
 if(name){d.name=name;got.push('客人')}else miss.push('客人');
 var rd=date?readDateText(date):null; if(rd&&rd.dateV){d.dateV=rd.dateV;d.timeV=rd.timeV;got.push('日期時間')}else miss.push('日期時間');
 if(from){d.from=from;got.push('舊址')}else miss.push('舊址');
 if(to){d.to=to;got.push('新址')}else miss.push('新址');
 if(fF) d.fromFloor=fF; if(tF) d.toFloor=tF; if(fE) d.fromElev=fE; if(tE) d.toElev=tE;
 if(fE||fF) got.push('舊址樓層／電梯'); else miss.push('舊址樓層／電梯');
 if(tE||tF) got.push('新址樓層／電梯'); else miss.push('新址樓層／電梯');
 var kw={move:/搬運|搬家|搬|路線|估價/,pack:/打包|包裝/,place:/歸位|整理上架|拆箱/,furn:/拆裝|拆床|組裝|拆卸/,junk:/清運|回收|丟棄|廢棄/,clean:/清潔|打掃|清掃/,store:/倉儲|寄放/};
 var hit=[];
 defs.forEach(function(x){ var re=kw[x.id]; if(re&&re.test(txt)){d.on[x.id]=true;hit.push(x.name)} else if(!re&&x.name&&x.type!=='lines'&&x.name!=='其他'&&txt.indexOf(x.name)>=0){d.on[x.id]=true;hit.push(x.name)} });
 if(hit.length) got.push('服務項目（'+hit.join('、')+'）'); else miss.push('服務項目');
 var est=txt.match(/估價[^\n$]*\$\s*([\d,]+)[^\n]*?客人看到[:：]\s*\$?\s*([\d,～~\-\s$]+)/);
 if(est) hints.push('官網估價：內部 $'+est[1]+'，客人看到 '+est[2].trim()+'（只供參考，沒有自動填）');
 var big=lab(['大型物品','家具／大型物品','家具/大型物品']); if(big&&!/[？?]|拍照給我/.test(big)) hints.push('大型物品：'+big);
 var things=lab(['東西','其他物品']); if(things&&!/[？?]/.test(things)) hints.push('東西：'+things);
 d.raw=txt;
 return '已幫你填：'+(got.join('、')||'（沒有）')+'。'+(miss.length?' 沒找到：'+miss.join('、')+'，請自己補。':'')+(hints.length?' 參考資料：'+hints.join('；')+'。':'')+' 請檢查一下再往下。金額不會自動填。';
}

/* ---------- APP side ---------- */
function dateYmdFields(d){
 var y='', m='', day='', p=String(d.dateV||'').split('-');
 if(p.length===3){ y=p[0]; m=String(+p[1]); day=String(+p[2]); }
 var nowY=new Date().getFullYear(), ys='<option value="">年</option>', ms='<option value="">月</option>', ds='<option value="">日</option>';
 for(var i=nowY-1;i<=nowY+2;i++) ys+='<option value="'+i+'"'+(String(i)===y?' selected':'')+'>'+i+' 年</option>';
 for(var j=1;j<=12;j++) ms+='<option value="'+j+'"'+(String(j)===m?' selected':'')+'>'+j+' 月</option>';
 for(var k=1;k<=31;k++) ds+='<option value="'+k+'"'+(String(k)===day?' selected':'')+'>'+k+' 日</option>';
 return '<div class="ymd"><select id="f_y" aria-label="年">'+ys+'</select><select id="f_m" aria-label="月">'+ms+'</select><select id="f_d" aria-label="日">'+ds+'</select></div>';
}
function readYmd(){
 var y=$('f_y')&&$('f_y').value, m=$('f_m')&&$('f_m').value, day=$('f_d')&&$('f_d').value;
 if(!y||!m||!day) return '';
 return y+'-'+String(m).padStart(2,'0')+'-'+String(day).padStart(2,'0');
}
function renderApp(){
 if(screen==='list') return renderList();
 var d=draft; ensureV(d); var t=totals(d);
 var h='<section><h1>'+(d._edit?'修改報價單':'開報價單')+'</h1>'+(d._edit?'<div class="box">改完按最下面的「儲存修改」。客人的連結不變，打開就會看到新內容，有效期限從儲存當下重算 3 天。</div>':'')
 +'<div class="steps"><span class="'+(step===1?'on':'')+'">1 客人與地址</span><span class="'+(step===2?'on':'')+'">2 項目與金額</span></div></section>';
 if(step===1){
  h+='<section><label>先把官網預約單（或客人傳來的資料）整段貼在這裡，按「自動幫我填」</label>'
  +'<textarea id="paste" rows="5" placeholder="例如：\n客人：王小姐\n日期：11/20 上午9點\n舊址：台中市北屯區○○路5樓無電梯\n新址：台中市西屯區○○路12樓有電梯\n要打包、清運">'+esc(d.raw)+'</textarea>'
  +'<button class="btn sec" id="doParse">自動幫我填</button><div class="box" id="pmsg" style="'+(d._pmsg?'':'display:none')+'">'+esc(d._pmsg||'')+'</div>'
  +'<div class="muted">這個功能是用關鍵字找（客人、日期、舊址、新址、服務項目），格式不一樣就會漏，漏掉的自己補。</div></section>';
  h+='<section class="tight"><h2>客人與地址</h2>'
  +'<input id="f_name" placeholder="客人姓名" value="'+esc(d.name)+'">'
  +'<div class="row2">'+dateYmdFields(d)+'<select id="f_timeV" aria-label="時間">'+SLOTS.map(function(x){return '<option value="'+x+'"'+((d.timeV||'待補')===x?' selected':'')+'>'+(x==='待補'?'時間待補':x)+'</option>'}).join('')+'</select></div>'
  +'<input id="f_from" placeholder="舊址（區域、路名）" value="'+esc(d.from)+'">'+elevRow('from',d)
  +'<input id="f_to" placeholder="新址（區域、路名）" value="'+esc(d.to)+'">'+elevRow('to',d)
  +'<div class="row" style="flex-wrap:wrap"><span class="muted">聯絡</span>'+ctcList().map(function(c){return '<button type="button" class="chip'+(d.ctc===c.k?' on':'')+'" data-ctc="'+esc(c.k)+'">'+esc(c.k)+'（'+esc(c.n)+'）</button>'}).join('')+'<button type="button" class="chip" id="ctcAdd">＋ 新增</button></div>'
  +'<div class="row" style="flex-wrap:wrap"><span class="muted">來源</span>'+srcList().map(function(k){return '<button type="button" class="chip'+(d.src===k?' on':'')+'" data-src="'+esc(k)+'">'+esc(nameOfTok(k))+'</button>'}).join('')+'<button type="button" class="chip" id="srcAdd">＋ 新增</button></div><div class="muted">聯絡＝在哪裡回客人；來源＝客人怎麼找到你（跟行事曆的「客源」是同一份，改名或刪除請到 設定→客源項目）。客人看不到，只會寫在行事曆標題最後面（例：賴.回）。</div></section>';
  h+='<section><button class="btn" id="toStep2">下一步：項目與金額</button></section>';
 } else {
  h+='<section><div class="sp"><h2>服務項目（點一下勾選）</h2><button class="btn sm sec" id="mng">'+(manage?'完成':'管理項目')+'</button></div>';
  if(manage){
   h+='<div class="box">在這裡可以改名稱、改計價方式、刪除，或新增自己的項目。</div>';
   defs.forEach(function(x,i){
    h+='<div class="card"><input data-dn="'+i+'" value="'+esc(x.name)+'"><select data-dt="'+i+'" style="min-height:44px;border:1px solid #CBD5E1;border-radius:10px;font:inherit;font-size:15px;padding:0 8px">'
    +Object.keys(TYPES).map(function(k){return '<option value="'+k+'"'+(x.type===k?' selected':'')+'>'+TYPES[k]+'</option>'}).join('')+'</select>'
    +'<button class="btn sm sec" data-dd="'+i+'">刪除這個項目</button></div>';
   });
   h+='<div class="card"><label>新增項目（每個新項目都能輸入細項、數量、金額）</label><input id="newName" placeholder="例如：鋼琴搬運"><button class="btn sm" id="addDef">＋ 新增</button></div>';
  } else {
   h+='<div class="chips">'+defs.map(function(x){return '<button type="button" class="chip'+(d.on[x.id]?' on':'')+'" data-chip="'+x.id+'">'+(d.on[x.id]?'✓ ':'')+esc(x.name)+'</button>'}).join('')+'</div>'
   +'<div class="muted">勾了「打包」或「歸位」，客人頁才會出現對應的說明。</div>';
  }
  h+='</section>';
  if(!manage){
   var any=false;
   defs.forEach(function(x){ if(d.on[x.id]) any=true; });
   if(any){
    h+='<section><h2>項目與金額（只有你看得到分項）</h2>';
    defs.forEach(function(x){
     if(!d.on[x.id]) return; var v=d.v[x.id], k=x.id;
     h+='<div class="card"><b>'+esc(x.name)+'</b>';
     if(x.type==='truck') h+='<div class="row"><input id="t_'+k+'" data-f="truck" data-k="'+k+'" inputmode="text" value="'+rtxt(v.truck,v.truckHi)+'" style="width:120px"><span class="muted">元／車 × 預估</span><input id="r_'+k+'" data-f="trips" data-k="'+k+'" inputmode="text" value="'+rtxt(v.trips,v.tripsHi)+'" style="width:72px"><span class="muted">車</span></div><div class="muted">車價、車數都可以寫區間，例如 7000~8000、1~2。車數可輸入 0.5（半車）、1.5（一車半）</div><div class="sp"><span class="muted">小計</span><b data-isub="'+k+'">'+itemSub(k,v)+'</b></div>';
     else if(x.type==='time') h+='<div class="muted">基本價、預估時數可以寫區間，例如 3000~4000、2~3</div><div class="row"><input id="p_'+k+'" data-f="price" data-k="'+k+'" inputmode="text" value="'+rtxt(v.price,v.priceHi)+'" style="width:110px"><span class="muted">元／</span><input id="h_'+k+'" data-f="hrs" data-k="'+k+'" inputmode="numeric" value="'+v.hrs+'" style="width:56px"><span class="muted">小時</span></div>'
      +'<div class="row"><span class="muted">超時每小時</span><input id="o_'+k+'" data-f="over" data-k="'+k+'" inputmode="numeric" value="'+v.over+'" style="width:96px"><span class="muted">元</span></div>'
      +'<div class="row"><span class="muted">預估共</span><input id="e_'+k+'" data-f="est" data-k="'+k+'" inputmode="text" value="'+rtxt(v.est,v.estHi)+'" style="width:72px"><span class="muted">小時</span><span style="flex:1"></span><b data-isub="'+k+'">'+itemSub(k,v)+'</b></div>';
     else if(x.type==='lines'){
      var sum=0, sumHi=0;
      v.lines.forEach(function(l,i){ sum+=qty(l)*l.p; sumHi+=qty(l)*(l.pHi>l.p?l.pHi:l.p);
       h+='<div class="row"><input data-ln="'+k+'|'+i+'" placeholder="細項，如：沙發" value="'+esc(l.n)+'" style="text-align:left;flex:1;min-width:0"><input id="q_'+k+'_'+i+'" data-lq="'+k+'|'+i+'" placeholder="數量" value="'+esc(l.q)+'" style="width:58px"><button type="button" class="btn sm sec" data-lw="'+k+'|'+i+'" style="width:40px;padding:0;min-height:44px" aria-label="一式">式</button><input id="lp_'+k+'_'+i+'" data-lp="'+k+'|'+i+'" inputmode="text" placeholder="0 或 1000~2000" value="'+rtxt(l.p,l.pHi)+'" style="width:112px"><button class="btn sm sec" data-ld="'+k+'|'+i+'" style="width:44px;padding:0" aria-label="刪除這一列">✕</button></div>';
      });
      h+='<div class="muted">每列：細項名稱／數量（可打「一式」，或按「式」）／單價（要看現場才能確定時，可以寫區間，例如 1000~2000）</div><button class="btn sm sec" data-la="'+k+'">＋ 加一列細項</button><div class="sp"><span class="muted">小計</span><b data-isub="'+k+'">'+fr(sum,sumHi)+'</b></div>';
     } else h+='<div class="sp"><label>金額（可寫區間，例如 1000~2000）</label><input id="m_'+k+'" data-fa="'+k+'" inputmode="text" placeholder="0 或 1000~2000" value="'+rtxt(v.amt,v.amtHi)+'" style="width:140px"></div>';
     h+='</div>';
    });
    h+='<div style="height:1px;background:#E2E8F0"></div>'
    +'<div class="sp"><span class="muted">小計（自動加總）</span><b id="sSub">'+fr(t.sub,t.subHi)+'</b></div>'
    +'<div class="sp"><label for="f_disc" style="color:#B45309;font-weight:700;font-size:14px">折扣金額（沒有就留空）</label><input id="f_disc" inputmode="numeric" placeholder="0" value="'+(d.disc||'')+'" style="width:120px;text-align:right"></div>'
    +'<div class="sp"><span class="muted">客人看到的總價</span><span class="big" id="sTot" style="font-size:'+(t.totalHi?'22':'30')+'px">'+fr(t.total,t.totalHi)+'</span></div>'
    +'<div class="sp"><span class="muted">訂金（自動取整讓尾款是整數、最低 $500；寫區間時以最低價計）</span><b id="sDep">'+fm(t.dep)+'</b></div>'
    +'<div class="box" style="background:#FEF9E7;color:#7A5B00">總價 15,000 以下：客人一鍵確認。超過會自動要求手寫簽名。</div></section>';
    h+='<section><label for="f_note">給客人的備註（選填）</label><textarea id="f_note" placeholder="例如：電梯已預約、搬完幫忙拆床架">'+esc(d.note)+'</textarea>'
    +'<button class="btn" id="gen">'+(d._edit?'儲存修改（連結不變）':'產生報價單連結')+'</button></section>';
   } else h+='<section><div class="muted">請先勾選服務項目，金額欄才會出現。</div></section>';
  }
  h+='<section><button class="btn sec" id="toStep1">上一步：客人與地址</button></section>';
 }
 h+='<section><button class="btn sec" id="cancelNew">回清單</button></section>';
 rootEl.innerHTML=h; bindApp();
}
function elevRow(k,d){
 return '<div class="row"><input id="fl_'+k+'" data-fl="'+k+'" inputmode="numeric" placeholder="幾" class="fl" value="'+esc(d[k+'Floor'])+'"><span class="muted">樓</span>'
 +'<button type="button" class="chip'+(d[k+'Elev']==='有'?' on':'')+'" data-el="'+k+'|有">有電梯</button><button type="button" class="chip'+(d[k+'Elev']==='無'?' on':'')+'" data-el="'+k+'|無">無電梯</button></div>';
}
var noSel=false;
function bindApp(){
 var d=draft;
 function live(){ var t=totals(draft); t.items.forEach(function(i){ var e=rootEl.querySelector('[data-isub="'+i.id+'"]'); if(e) e.textContent=fr(i.amt,i.amtHi||0); });
  if($('sSub'))$('sSub').textContent=fr(t.sub,t.subHi); if($('sTot')){ $('sTot').textContent=fr(t.total,t.totalHi); $('sTot').style.fontSize=(t.totalHi?'22':'30')+'px'; } if($('sDep'))$('sDep').textContent=fm(t.dep); }
 function rk(id){ live(); }
 function rkOld(id){ var el=$(id), pos=el?el.selectionStart:0; renderApp(); var e2=$(id); if(e2){noSel=true; e2.focus(); noSel=false; try{e2.setSelectionRange(pos,pos)}catch(x){}} }
 [['f_name','name'],['f_from','from'],['f_to','to'],['f_note','note']].forEach(function(p){ var el=$(p[0]); if(el) el.oninput=function(){d[p[1]]=el.value}; });
 function syncYmd(){ d.dateV=readYmd(); }
 if($('f_y')) $('f_y').onchange=syncYmd;
 if($('f_m')) $('f_m').onchange=syncYmd;
 if($('f_d')) $('f_d').onchange=syncYmd;
 if($('f_timeV')) $('f_timeV').onchange=function(){d.timeV=this.value};
 if($('toStep2')) $('toStep2').onclick=function(){ d.dateV=readYmd(); step=2; renderApp(); window.scrollTo(0,0); };
 if($('toStep1')) $('toStep1').onclick=function(){ step=1; renderApp(); window.scrollTo(0,0); };
 if($('paste')) $('paste').oninput=function(){d.raw=this.value};
 if($('doParse')) $('doParse').onclick=function(){ d._pmsg=parsePaste($('paste').value); renderApp(); };
 if($('f_disc')) $('f_disc').oninput=function(){d.disc=n(this.value); rk('f_disc')};
 rootEl.querySelectorAll('[data-f]').forEach(function(el){ el.oninput=function(){ var v=d.v[el.getAttribute('data-k')], f=el.getAttribute('data-f'); if(f==='trips'||f==='est'){ var rd=rngD(el.value); v[f]=rd.lo; v[f+'Hi']=rd.hi; } else if(f==='truck'||f==='price'){ var ri=rng(el.value); v[f]=ri.lo; v[f+'Hi']=ri.hi; } else v[f]=n(el.value); if(f==='trips'&&!(v.trips>0))v.trips=0; if(f==='hrs'&&v.est<v.hrs)v.est=v.hrs; rk(el.id)}; });
  if($('srcAdd')) $('srcAdd').onclick=function(){ var v=prompt('新增來源（客人怎麼找到你，例如：社團、整理師）'); v=(v||'').trim(); if(!v) return; var l=leadNames().slice(); if(l.indexOf(v)<0) l.push(v); var tk=prompt('標題裡要用哪一個字代表它？（選填，例如：社；不填就寫全名）'); tk=(tk||'').trim(); var patch={leads:l}; if(tk&&tk.length<=2){ var m=Object.assign({},leadMapQ()); m[tk]=v; patch.leadMap=m; } api.saveSettings(patch); d.src=tk&&tk.length<=2?tk:v; renderApp(); };
 if($('ctcAdd')) $('ctcAdd').onclick=function(){ var k=addContact(); if(k){ d.ctc=k; renderApp(); } };
 rootEl.querySelectorAll('[data-ctc]').forEach(function(b){ b.onclick=function(){ var k=b.getAttribute('data-ctc'); d.ctc=(d.ctc===k?'':k); renderApp(); }; });
 rootEl.querySelectorAll('[data-src]').forEach(function(b){ b.onclick=function(){ var k=b.getAttribute('data-src'); d.src=(d.src===k?'':k); renderApp(); }; });
 rootEl.querySelectorAll('[data-chip]').forEach(function(b){ b.onclick=function(){var k=b.getAttribute('data-chip'); d.on[k]=!d.on[k]; renderApp()}; });
 rootEl.querySelectorAll('[data-ln]').forEach(function(el){ el.oninput=function(){var p=el.getAttribute('data-ln').split('|'); d.v[p[0]].lines[+p[1]].n=el.value}; });
 rootEl.querySelectorAll('[data-lq]').forEach(function(el){ el.oninput=function(){var p=el.getAttribute('data-lq').split('|'); d.v[p[0]].lines[+p[1]].q=el.value; rk(el.id)}; });
 rootEl.querySelectorAll('[data-lp]').forEach(function(el){ el.oninput=function(){var p=el.getAttribute('data-lp').split('|'); var r=rng(el.value), ln=d.v[p[0]].lines[+p[1]]; ln.p=r.lo; ln.pHi=r.hi; rk(el.id)}; });
 rootEl.querySelectorAll('[data-fa]').forEach(function(el){ el.oninput=function(){ var v=d.v[el.getAttribute('data-fa')], r=rng(el.value); v.amt=r.lo; v.amtHi=r.hi; rk(el.id)}; });
 rootEl.querySelectorAll('[data-lw]').forEach(function(b){ b.onclick=function(){var p=b.getAttribute('data-lw').split('|'); var l=d.v[p[0]].lines[+p[1]]; l.q=(l.q==='一式'?'1':'一式'); renderApp()}; });
 rootEl.querySelectorAll('[data-ld]').forEach(function(b){ b.onclick=function(){var p=b.getAttribute('data-ld').split('|'); var ls=d.v[p[0]].lines; ls.splice(+p[1],1); if(!ls.length)ls.push({n:'',q:'1',p:0}); renderApp()}; });
 rootEl.querySelectorAll('[data-la]').forEach(function(b){ b.onclick=function(){d.v[b.getAttribute('data-la')].lines.push({n:'',q:'1',p:0}); renderApp()}; });
 rootEl.querySelectorAll('[data-fl]').forEach(function(el){ el.oninput=function(){ d[el.getAttribute('data-fl')+'Floor']=el.value.replace(/[^0-9]/g,''); }; });
 rootEl.querySelectorAll('[data-el]').forEach(function(b){ b.onclick=function(){ var p=b.getAttribute('data-el').split('|'); d[p[0]+'Elev']=p[1]; renderApp(); }; });
 rootEl.querySelectorAll('[data-f],[data-lq],[data-lp],[data-fa],#f_disc').forEach(function(el){ el.onchange=function(){ renderApp(); }; });
 rootEl.querySelectorAll('input[inputmode=numeric],input[inputmode=decimal]').forEach(function(el){ el.onfocus=function(){ if(noSel) return; var t=this; setTimeout(function(){ try{t.select()}catch(e){} },0); }; });
 if($('mng')) $('mng').onclick=function(){manage=!manage; renderApp()};
 rootEl.querySelectorAll('[data-dn]').forEach(function(el){ el.oninput=function(){defs[+el.getAttribute('data-dn')].name=el.value; saveDefs()}; });
 rootEl.querySelectorAll('[data-dt]').forEach(function(el){ el.onchange=function(){var x=defs[+el.getAttribute('data-dt')]; x.type=el.value; d.v[x.id]=defaultVal(x); saveDefs(); renderApp()}; });
 rootEl.querySelectorAll('[data-dd]').forEach(function(b){ b.onclick=function(){var i=+b.getAttribute('data-dd'); delete d.on[defs[i].id]; defs.splice(i,1); saveDefs(); renderApp()}; });
 if($('addDef')) $('addDef').onclick=function(){ var nm=$('newName').value.trim(); if(!nm){alert2('請先輸入項目名稱');return;} var x={id:'c'+Date.now(),name:nm,type:'lines'}; defs.push(x); d.v[x.id]=defaultVal(x); saveDefs(); renderApp(); };
 $('cancelNew').onclick=function(){screen='list';manage=false;step=1;renderApp()};
 if($('gen')) $('gen').onclick=function(){
  var t=totals(d);
  if(!d.name.trim()){ alert2('請先填客人姓名'); return; }
  if(!t.items.length){ alert2('請至少勾一個服務項目'); return; }
  var today=new Date(), ymd0=today.getFullYear()+String(today.getMonth()+1).padStart(2,'0')+String(today.getDate()).padStart(2,'0');
  var cnt=api.quotes().filter(function(x){return String(x.no||'').indexOf('Q-'+ymd0)===0}).length+1;
  var tok=d._edit||randToken();
  var snap=JSON.parse(JSON.stringify(d)); delete snap._edit; delete snap._pmsg; delete snap._booking;
  if(d._edit){
   var old=find(d._edit); if(!old){ alert2('找不到原本的報價單'); return; }
   var patch={name:d.name,date:dateText(d),from:addr(d.from,d.fromFloor,d.fromElev),to:addr(d.to,d.toFloor,d.toElev),items:t.items,sub:t.sub,subHi:t.subHi,disc:t.disc,total:t.total,totalHi:t.totalHi,dep:t.dep,note:d.note,boxes:boxesFor(d),ctc:d.ctc||'',src:d.src||'',calBase:buildTitle(d,true),calTitle:buildTitle(d),form:snap,validFrom:new Date().toISOString(),editedAt:new Date().toISOString()};
   Promise.resolve(api.updateQuote(d._edit,patch)).then(function(){ toast2('已儲存修改'); }).catch(function(e){ alert2('儲存失敗（'+((e&&e.code)||'錯誤')+'）'); });
   screen='list'; openId=d._edit; openSet[d._edit]=true; draft=null; renderApp(); return;
  }
  var q={no:'Q-'+ymd0+'-'+String(cnt).padStart(2,'0'),id:tok,token:tok,
   name:d.name,date:dateText(d),from:addr(d.from,d.fromFloor,d.fromElev),to:addr(d.to,d.toFloor,d.toElev),pay:getPay(),items:t.items,sub:t.sub,subHi:t.subHi,disc:t.disc,total:t.total,totalHi:t.totalHi,dep:t.dep,note:d.note,
   status:'未確認',custNote:'',sig:null,at:null,form:snap,validFrom:new Date().toISOString(),boxes:boxesFor(d),ctc:d.ctc||'',src:d.src||'',calBase:buildTitle(d,true),calTitle:buildTitle(d)};
  var saved=Promise.resolve(api.saveQuote(q)); saved.catch(function(e){ alert2('存到雲端失敗（'+((e&&e.code)||'錯誤')+'）：請確認 Firebase 規則已設定，客人才打得開連結'); }); if(d._booking&&api.updateBooking) Promise.resolve(api.updateBooking(d._booking,{status:'quoted',quoteId:q.id})).catch(function(){}); copyOut(q,'msg',saved); screen='list'; openId=q.id; openSet[q.id]=true; renderApp();
 };
}
function randToken(){ var a=new Uint8Array(16); (window.crypto||window.msCrypto).getRandomValues(a); return Array.prototype.map.call(a,function(x){return ('0'+x.toString(16)).slice(-2)}).join(''); }
function toast2(m){ alert2(m); }
var BASE='https://kk3414966-cmd.github.io/business-sites/moving/quote.html?t=';
function alert2(m){ var e=document.createElement('div'); e.className='banner'; e.style.cssText='position:fixed;top:60px;left:50%;transform:translateX(-50%);max-width:400px;z-index:20;border-radius:10px;font-size:14px'; e.textContent=m; document.body.appendChild(e); setTimeout(function(){e.remove()},2200); }

// ===== 短網址（is.gd，JSONP，失敗就用原網址）＋ 給客人的文案 =====
function shortenUrl(url){ return new Promise(function(res){ var done=false, cb='_isgd'+Date.now(), sc=document.createElement('script');
 function fin(v){ if(done) return; done=true; try{ delete window[cb]; }catch(e){ window[cb]=undefined; } try{ sc.remove(); }catch(e){} res(v||''); }
 window[cb]=function(r){ fin(r&&r.shorturl); }; sc.onerror=function(){ fin(''); };
 sc.src='https://is.gd/create.php?format=json&callback='+cb+'&url='+encodeURIComponent(url); document.head.appendChild(sc); setTimeout(function(){ fin(''); },7000); }); }
function custMsg(q,link){
 return (q.name?q.name+' ':'')+'您好，我是搬家專車 😊\n這是您這次搬家的報價單，請點開看看內容：\n'+link+'\n\n搬家日期：'+q.date+'\n總價：'+fq(q)+(q.totalHi>q.total?'（實際金額依現場確認）':'')+'（訂金 '+fm(q.dep)+(q.totalHi>q.total?'，以最低價計':'')+'）\n\n內容沒問題的話，請在頁面按「確認」，再依頁面上的匯款資訊轉訂金；匯款後麻煩截圖回傳給我，我就幫您把時間排進去。\n有任何問題直接回我就好，謝謝！';
}
function linkFor(q,ready){ if(q.short) return Promise.resolve(q.short); return shortenUrl(BASE+q.token).then(function(s){ if(s){ q.short=s; Promise.resolve(ready).then(function(){ return api.updateQuote(q.token,{short:s}); }).catch(function(){}); } return s||(BASE+q.token); }); }
function copyOut(q,mode,ready){
 var lp=linkFor(q,ready), tp=lp.then(function(l){ return mode==='link'?l:custMsg(q,l); });
 var okMsg=mode==='link'?'已複製連結':'已複製給客人的文案（含連結），直接貼到 LINE';
 function manual(){ tp.then(function(t){ var o=document.createElement('div'); o.style.cssText='position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:50;display:flex;align-items:center;justify-content:center;padding:16px'; o.innerHTML='<div style="background:#fff;border-radius:14px;padding:14px;max-width:440px;width:100%"><b>自動複製失敗，請長按文字全選後複製</b><textarea readonly rows="9" style="width:100%;margin-top:8px;font:inherit;font-size:14px"></textarea><button class="btn" style="margin-top:8px">關閉</button></div>'; var ta=o.querySelector('textarea'); ta.value=t; o.querySelector('button').onclick=function(){ o.remove(); }; document.body.appendChild(o); try{ ta.focus(); ta.select(); }catch(e){} }); }
 function plain(){ tp.then(function(t){ return navigator.clipboard.writeText(t); }).then(function(){ toast2(okMsg); },manual); }
 try{
  if(navigator.clipboard&&window.ClipboardItem){ navigator.clipboard.write([new ClipboardItem({'text/plain':tp.then(function(t){ return new Blob([t],{type:'text/plain'}); })})]).then(function(){ toast2(okMsg); },plain); }
  else if(navigator.clipboard) plain(); else manual();
 }catch(e){ plain(); }
}
var openSet={}, moreSet={}, showPay=false, showVoid=false;
function qCard(q){
 var pc=isExpired(q)?'p2':(q.status==='未確認'?'p0':'p1');
 var st=q.status==='已確認'&&q.sig?'已確認・已簽名':(isExpired(q)?'已過期':q.status);
 var op=!!openSet[q.id];
 var h='<section class="card qrow" style="margin:8px 12px;padding:10px 12px;gap:6px"><div class="sp" data-tg="'+q.id+'" style="cursor:pointer"><div style="min-width:0"><b>'+esc(q.name)+'</b><div class="muted" style="line-height:1.4">'+esc(q.date)+'・'+fq(q)+'</div></div><span class="pill '+pc+'" style="white-space:nowrap">'+st+(op?' ▲':' ▼')+'</span></div>';
 if(op){
  h+='<div class="muted">'+esc(q.no||q.id)+((q.totalHi||q.total)>CUR?'・需簽名':'')+(q.status==='未確認'&&validUntil(q)?'・'+(isExpired(q)?'已於 ':'有效至 ')+validUntil(q)+(isExpired(q)?' 過期':''):'')+'</div>'
  +(q.calTitle!==undefined?'<div class="box"><label>行事曆標題（客人確認後照這個加進行事曆，可以直接改）</label><input data-ct="'+q.id+'" value="'+esc(q.calTitle)+'" style="margin-top:6px"></div>':'')
  +(q.custNote?'<div class="box">客人備註：'+esc(q.custNote)+'</div>':'')
  +(q.calTitle!==undefined?'<div class="row" style="flex-wrap:wrap"><span class="muted">聯絡</span>'+ctcList().map(function(c){return '<button type="button" class="chip'+(q.ctc===c.k?' on':'')+'" data-qctc="'+q.id+'|'+esc(c.k)+'">'+esc(c.k)+'</button>'}).join('')+'<button type="button" class="chip" data-qctcadd="'+q.id+'">＋ 新增</button></div><div class="row" style="flex-wrap:wrap"><span class="muted">來源</span>'+srcList().map(function(k){return '<button type="button" class="chip'+(q.src===k?' on':'')+'" data-qsrc="'+q.id+'|'+esc(k)+'">'+esc(nameOfTok(k))+'</button>'}).join('')+'</div>':'')
  +'<div class="row" style="flex-wrap:wrap"><button class="btn sm" data-copy="'+q.id+'">複製給客人的文案</button><button class="btn sm sec" data-copyl="'+q.id+'">複製連結</button><button class="btn sm sec" data-qmore="'+q.id+'">'+(moreSet[q.id]?'收起更多':'更多')+'</button></div>'
  +(moreSet[q.id]?'<div class="row" style="flex-wrap:wrap"><button class="btn sm sec" data-open="'+q.id+'">看客人頁</button>'
  +(q.status==='未確認'&&q.form?'<button class="btn sm sec" data-edit="'+q.id+'">修改報價單</button>':'')+(!isExpired(q)?'<button class="btn sm sec" data-void="'+q.id+'">設為已過期</button>':'<button class="btn sm sec" data-del="'+q.id+'" style="color:#B91C1C;border-color:#B91C1C">刪除</button>')+'</div>':'');
 }
 return h+'</section>';
}
var PURGE_MS=9*24*3600*1000; // 3 天有效 + 過期後再留 6 天，之後自動刪除
var purging={};
function purgeOld(){
 api.quotes().forEach(function(q){
  if(q.status==='已確認'||purging[q.id]) return;
  var t=Date.parse(q.validFrom||q.createdAt||''); if(isNaN(t)||Date.now()<=t+PURGE_MS) return;
  purging[q.id]=1; logQ(q,{out:q.lost?'流失':'過期',reason:q.lost?q.lost.r:'',at:q.lost?tms(q.lost.at):expT(q)}).then(function(){return api.deleteQuote(q.id)}).catch(function(){ delete purging[q.id]; });
 });
}
function bookingOf(bk){ try{ return JSON.parse(bk.json||'{}'); }catch(e){ return {}; } }
function bookingDraft(bk){
 var b=bookingOf(bk), j=b.job||{}, d=newDraft();
 d.name=b.name||''; d.dateV=b.date||'';
 var h=parseInt(b.hour,10), lab=isNaN(h)?'':String(h).padStart(2,'0')+':00';
 if(lab&&SLOTS.indexOf(lab)>=0) d.timeV=lab; else if(/上午/.test(b.slotLabel||'')) d.timeV='上午'; else if(/下午/.test(b.slotLabel||'')) d.timeV='下午'; else if(/晚上/.test(b.slotLabel||'')) d.timeV='晚上';
 function side(city,dist,addr,fl){ return {t:[city,dist,addr].filter(Boolean).join(' ').replace(/^(\S+) (\S+)/,'$1$2'), f:(j.carry==='1'||!fl||fl==='elev')?'':fl, e:j.carry==='1'?'有':(fl==='elev'?'有':(fl?'無':'有'))}; }
 var f=side(j.fromCity,j.fromDist,b.fromAddr,j.fromFloor), t=side(j.toCity,j.toDist,b.toAddr,j.toFloor);
 d.from=f.t; d.fromFloor=f.f; d.fromElev=f.e; d.to=t.t; d.toFloor=t.f; d.toElev=t.e;
 d.on.move=true; if(j.pack) d.on.pack=true; if(j.restore) d.on.place=true;
 var lm=String(j.loadLabel||''); d.v.move.trips=/半/.test(lm)?0.5:(/兩|二|2/.test(lm)?2:(/三|3/.test(lm)?3:1));
 d.note='';
 var heard=b.heard||''; if(heard&&leadNames().indexOf(heard)>=0) d.src=tokenOf(heard);
 d.raw=b.text||'';
 var hint=[]; if(b.quote&&b.quote.shown) hint.push('官網估價（客人看到）：'+b.quote.shown+(b.quote.low!=null&&b.quote.high!=null?'；內部 $'+Number(b.quote.low).toLocaleString('en-US')+(b.quote.low!==b.quote.high?'～$'+Number(b.quote.high).toLocaleString('en-US'):''):''));
 if(lm) hint.push('東西：'+lm); if(b.phone) hint.push('電話：'+b.phone+(b.lineName?'，LINE：'+b.lineName:'')); if(b.note) hint.push('客人附註：'+b.note);
 d._pmsg='已用官網預約資料填好，金額沒有自動填，請自己確認。'+(hint.length?' 參考：'+hint.join('；')+'。':'');
 d._booking=bk.id;
 return d;
}
function bookingCard(bk){
 var b=bookingOf(bk), j=b.job||{};
 return '<section class="card" style="margin:8px 12px;padding:10px 12px;gap:6px"><div class="sp"><b>'+esc(b.name||bk.name||'（沒填稱呼）')+'</b><span class="pill p0">新預約</span></div>'
 +'<div class="muted" style="line-height:1.5">'+esc((b.date||'')+' '+(b.slotLabel||''))+'<br>'+esc((j.fromCity||'')+(j.fromDist||'')+' → '+(j.toCity||'')+(j.toDist||''))+(b.quote&&b.quote.shown?'<br>官網估價 '+esc(b.quote.shown):'')+'</div>'
 +'<div class="row" style="flex-wrap:wrap"><button class="btn sm" data-bk="'+bk.id+'">開報價單（已填好）</button><button class="btn sm sec" data-bkx="'+bk.id+'">略過</button></div></section>';
}
var FU_DEF=['已報價再問','客人考慮中','等客人看房','等日期'], LOSS_DEF=['太貴','找別家','延期','沒回'];
var bTab='w', pick={}, showOpt=false, showRep=false, stamped={};
function optList(k,def){ var l=(api.settings()||{})[k]; return (l&&l.length)?l:def; }
function weekStart(){ var d=new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate()-((d.getDay()+6)%7)); return d.getTime(); }
function tms(s){ var t=typeof s==='number'?s:Date.parse(s||''); return isNaN(t)?0:t; }
function sentT(q){ return tms(q.validFrom||q.createdAt); }
function expT(q){ return sentT(q)+VALID_MS; }
function md(t){ var d=new Date(t); return (d.getMonth()+1)+'/'+d.getDate(); }
function qLog(){ var l=(api.settings()||{}).quoteLog; return Array.isArray(l)?l.slice():[]; }
function logQ(q,extra){ var old=qLog(), prev=old.filter(function(x){return x.id===q.id})[0]||{}, l=old.filter(function(x){return x.id!==q.id}); l.push(Object.assign({},prev,{id:q.id,name:q.name,total:Number(q.total)||0,sent:sentT(q),exp:expT(q)},extra||{})); if(l.length>500) l=l.slice(-500); return Promise.resolve(api.saveSettings({quoteLog:l})); }
function qById(id){ return api.quotes().filter(function(x){return x.id===id})[0]; }
function cb(attr,val,txt){ return '<button type="button" class="chip" '+attr+'="'+esc(val)+'">'+esc(txt)+'</button>'; }
function nCard(q,tab){
 var id=q.id, p=pick[id]||'', left=expT(q)-Date.now();
 var h='<section class="card" style="margin:8px 12px;padding:10px 12px;gap:6px"><div class="sp" data-tg="'+esc(id)+'" style="cursor:pointer"><b>'+esc(q.name)+'</b><b>'+fq(q)+'</b></div>';
 var sub='報價 '+md(sentT(q));
 if(tab==='w') sub+='・'+(left<86400000?'<span style="color:#C2410C;font-weight:700">'+validUntil(q)+' 到期（剩約 '+Math.max(1,Math.ceil(left/3600000))+' 小時）</span>':validUntil(q)+' 到期');
 else if(tab==='c') sub+='・'+(q.sig?'已確認・已簽名':'已確認')+(q.confAt?'・'+md(tms(q.confAt)):'');
 else sub+='・'+(q.lost?'流失：'+esc(q.lost.r):(q.status==='作廢'?'已作廢':'已過期沒回'));
 if(q.src) sub+='・來源：'+esc(nameOfTok(q.src));
 h+='<div class="muted" style="line-height:1.5">'+sub+'</div>';
 if(q.fu) h+='<div class="muted" style="color:#1F3A5F">跟進：'+esc(q.fu.n)+'（'+md(tms(q.fu.at))+(q.fu.c>1?'・第 '+q.fu.c+' 次':'')+'）</div>';
 if(tab==='w') h+='<div class="row" style="gap:6px"><button class="btn sm sec" style="flex:1" data-nfu="'+esc(id)+'">跟進過了</button><button class="btn sm" style="flex:1;background:#16A34A" data-nok="'+esc(id)+'">客人確認</button><button class="btn sm" style="flex:1;background:#DC2626" data-nlost="'+esc(id)+'">客人流失</button></div>';
 else if(tab==='v'&&!q.lost) h+='<div class="row"><button class="btn sm sec" data-nlost="'+esc(id)+'">補記流失原因</button></div>';
 if(p==='fu'||p==='lost'){ var ol=p==='fu'?optList('quoteFu',FU_DEF):optList('quoteLoss',LOSS_DEF); h+='<div class="muted" style="font-weight:700">'+(p==='fu'?'這次跟進的狀況（點一個就存好）':'客人為什麼沒成（點一個就存好）')+'</div><div class="row" style="flex-wrap:wrap;gap:6px">'+ol.map(function(t,i){return cb(p==='fu'?'data-pfu':'data-plost',id+'|'+i,t)}).join('')+cb('data-nopt','1','✎ 改選項')+'</div>'; }
 if(openSet[id]) h+=qCard(q);
 return h+'</section>';
}
function board(g){
 var wk=weekStart(), now=Date.now(), logs=qLog(), all=api.quotes();
 g.c.forEach(function(q){ if(!q.confAt&&!stamped[q.id]){ stamped[q.id]=1; var s=sentT(q); Promise.resolve(api.updateQuote(q.token,{confAt:(now-s<7*86400000)?now:s})).catch(function(){}); } });
 var sum=function(a){return a.reduce(function(s,q){return s+(Number(q.total)||0)},0)};
 var cW=g.c.filter(function(q){return tms(q.confAt)>=wk});
 var cur={}; all.forEach(function(q){cur[q.id]=1});
 var exW=g.v.filter(function(q){return !q.lost&&expT(q)>=wk&&expT(q)<=now}).length+logs.filter(function(x){return !cur[x.id]&&x.out==='過期'&&x.exp>=wk}).length;
 var stat=function(n,l,s){return '<div style="background:#F4F6FA;border-radius:10px;padding:8px;text-align:center"><b style="display:block;font-size:20px">'+n+'</b><span class="muted" style="font-size:11px">'+l+(s?'<br>'+s:'')+'</span></div>'};
 var h='<section style="padding:12px 16px"><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">'+stat(g.w.length,'等確認',fm(sum(g.w)))+stat(cW.length,'本週確認',fm(sum(cW)))+stat(exW,'本週過期','')+'</div></section>';
 var tabs=[['w','等確認',g.w.length],['c','已確認',g.c.length],['v','已結束',g.v.length]];
 h+='<div style="display:flex;gap:6px;margin:0 16px 4px">'+tabs.map(function(t){var on=bTab===t[0]; return '<button type="button" data-btab="'+t[0]+'" style="flex:1;padding:8px 4px;border-radius:8px;border:0;font-size:14px;'+(on?'background:#1F6FEB;color:#fff':'background:#E8ECF3;color:#1d2530')+'">'+t[1]+'（'+t[2]+'）</button>'}).join('')+'</div>';
 var list=bTab==='c'?g.c.slice().sort(function(a,b){return tms(b.confAt)-tms(a.confAt)}):(bTab==='v'?g.v.slice().sort(function(a,b){return sentT(b)-sentT(a)}):g.w.slice().sort(function(a,b){return expT(a)-expT(b)}));
 h+=list.length?list.map(function(q){return nCard(q,bTab)}).join(''):'<section><div class="muted">這裡沒有報價單。</div></section>';
 if(bTab==='v'&&g.v.length) h+='<section style="padding:4px 16px"><button class="btn sm sec" id="delAllVoid" style="color:#B91C1C;border-color:#B91C1C">全部刪除（'+g.v.length+' 張）</button></section>';
 var ents={}; logs.forEach(function(x){ents[x.id]={sent:x.sent,total:x.total||0,out:x.out||'',reason:x.reason||'',at:tms(x.at)}});
 all.forEach(function(q){ var o=q.status==='已確認'?'確認':(q.lost?'流失':(isExpired(q)?'過期':'等')); ents[q.id]={sent:sentT(q),total:Number(q.total)||0,out:o,reason:q.lost?q.lost.r:'',at:q.lost?tms(q.lost.at):tms(q.confAt)}; });
 var arr=Object.keys(ents).map(function(k){return ents[k]});
 var sw=arr.filter(function(e){return e.sent>=wk}), okW=sw.filter(function(e){return e.out==='確認'});
 var lostW=arr.filter(function(e){return e.out==='流失'&&e.at>=wk}), rs={};
 lostW.forEach(function(e){rs[e.reason||'沒寫原因']=(rs[e.reason||'沒寫原因']||0)+1});
 var fuW=all.filter(function(q){return q.fu&&tms(q.fu.at)>=wk}).length;
 h+='<section style="padding:12px 16px"><div class="sp" data-orep="1" style="cursor:pointer"><h2>本週報表</h2><span class="muted">'+(showRep?'收起 ▲':'展開 ▼')+'</span></div>'+(showRep?'<div style="line-height:1.9;font-size:14px">本週開出：<b>'+sw.length+'</b> 張（'+fm(sw.reduce(function(s,e){return s+e.total},0))+'）<br>已確認：<b>'+okW.length+'</b> 張・確認率 <b>'+(sw.length?Math.round(okW.length/sw.length*100):0)+'%</b><br>客人流失：<b>'+lostW.length+'</b> 張'+(lostW.length?'（'+Object.keys(rs).map(function(k){return esc(k)+' '+rs[k]}).join('・')+'）':'')+'<br>過期沒回：<b>'+sw.filter(function(e){return e.out==='過期'}).length+'</b> 張<br>本週有跟進的：<b>'+fuW+'</b> 張<div class="muted">週一到現在。確認率＝本週開出的報價單裡已確認的比例。</div></div>':'')+'</section>';
 function blk(k,t,list){ return '<div class="muted" style="font-weight:700;margin-top:8px">'+t+'</div><div class="row" style="flex-wrap:wrap;gap:6px">'+list.map(function(x,i){return '<span class="chip" style="display:inline-flex;gap:8px">'+esc(x)+'<b data-odel="'+k+'|'+i+'" style="cursor:pointer;color:#B91C1C">×</b></span>'}).join('')+'</div><div class="row" style="margin-top:6px"><input id="oin_'+k+'" placeholder="新增一個選項" style="flex:1"><button class="btn sm" data-oadd="'+k+'">加</button></div>'; }
 h+='<section id="optPanel" style="padding:12px 16px"><div class="sp" data-otg="1" style="cursor:pointer"><h2>改按鈕選項</h2><span class="muted">'+(showOpt?'收起 ▲':'展開 ▼')+'</span></div>'+(showOpt?blk('quoteFu','「跟進過了」的選項',optList('quoteFu',FU_DEF))+blk('quoteLoss','「客人流失」的原因',optList('quoteLoss',LOSS_DEF))+'<div class="muted">按 × 刪掉、下面輸入文字按「加」新增。全部刪光會變回預設。</div>':'')+'</section>';
 return h;
}
function bindBoard(){
 function err(e){ alert2('儲存失敗（'+((e&&e.code)||'錯誤')+'）'); }
 function each(sel,fn){ rootEl.querySelectorAll(sel).forEach(function(b){ b.onclick=function(){ fn(b); }; }); }
 each('[data-btab]',function(b){ bTab=b.getAttribute('data-btab'); renderList(); });
 each('[data-nfu]',function(b){ var id=b.getAttribute('data-nfu'); pick[id]=pick[id]==='fu'?'':'fu'; renderList(); });
 each('[data-nlost]',function(b){ var id=b.getAttribute('data-nlost'); pick[id]=pick[id]==='lost'?'':'lost'; renderList(); });
 each('[data-nopt]',function(){ showOpt=true; renderList(); var el=$('optPanel'); if(el&&el.scrollIntoView) el.scrollIntoView(); });
 each('[data-orep]',function(){ showRep=!showRep; renderList(); });
 each('[data-otg]',function(){ showOpt=!showOpt; renderList(); });
 each('[data-nok]',function(b){ var q=qById(b.getAttribute('data-nok')); if(!q||!confirm('客人已經確認「'+q.name+'」了？按確定會改成「已確認」。')) return; var now=Date.now(); Promise.resolve(api.updateQuote(q.token,{status:'已確認',confAt:now})).then(function(){ return logQ(q,{out:'確認',at:now}); }).then(function(){ toast2('已改成已確認'); }).catch(err); });
 each('[data-pfu]',function(b){ var p=b.getAttribute('data-pfu').split('|'), q=qById(p[0]), nm=optList('quoteFu',FU_DEF)[+p[1]]; if(!q||!nm) return; pick[q.id]=''; Promise.resolve(api.updateQuote(q.token,{fu:{n:nm,at:Date.now(),c:((q.fu&&q.fu.c)||0)+1}})).then(function(){ toast2('已記下：'+nm); renderList(); }).catch(err); });
 each('[data-plost]',function(b){ var p=b.getAttribute('data-plost').split('|'), q=qById(p[0]), nm=optList('quoteLoss',LOSS_DEF)[+p[1]]; if(!q||!nm) return; pick[q.id]=''; var now=Date.now(); Promise.resolve(api.updateQuote(q.token,{status:'作廢',lost:{r:nm,at:now}})).then(function(){ return logQ(q,{out:'流失',reason:nm,at:now}); }).then(function(){ toast2('已記下：流失（'+nm+'）'); renderList(); }).catch(err); });
 function addOpt(k){ var el=$('oin_'+k), v=el?el.value.trim():''; if(!v) return; var l=optList(k,k==='quoteFu'?FU_DEF:LOSS_DEF).slice(); if(l.indexOf(v)<0) l.push(v); var o={}; o[k]=l; Promise.resolve(api.saveSettings(o)).then(renderList).catch(err); }
 each('[data-oadd]',function(b){ addOpt(b.getAttribute('data-oadd')); });
 ['quoteFu','quoteLoss'].forEach(function(k){ var el=$('oin_'+k); if(el) el.onkeydown=function(e){ if(e.key==='Enter') addOpt(k); }; });
 each('[data-odel]',function(b){ var p=b.getAttribute('data-odel').split('|'), k=p[0], l=optList(k,k==='quoteFu'?FU_DEF:LOSS_DEF).slice(); l.splice(+p[1],1); var o={}; o[k]=l; Promise.resolve(api.saveSettings(o)).then(renderList).catch(err); });
}
function renderList(){
 purgeOld();
 var pay=getPay();
 var h='<section><h1>報價單</h1><button class="btn" id="newQ">＋ 開新報價單</button></section>';
 h+='<section style="padding:12px 16px"><div class="sp" id="tgPay" style="cursor:pointer"><h2>收款帳號'+(pay.acct?'（已設定）':'（還沒設定）')+'</h2><span class="muted">'+(showPay?'收起 ▲':'修改 ▼')+'</span></div>'
 +(showPay?'<label>銀行（含代號）</label><input id="pay_bank" value="'+esc(pay.bank)+'" placeholder="例如：○○銀行（代號 000）"><label>帳號</label><input id="pay_acct" inputmode="numeric" value="'+esc(pay.acct)+'" placeholder="輸入你的收款帳號"><label>戶名</label><input id="pay_holder" value="'+esc(pay.holder)+'" placeholder="戶名"><div class="muted">客人按確認之後才看得到。</div>':'')+'</section>';
 var bks=(api.bookings?api.bookings():[]).filter(function(x){return x.status==='new'});
 if(bks.length) h+='<div class="muted" style="margin:14px 16px 0;font-weight:700;color:#B45309">官網新預約（'+bks.length+'）：點一下就開好報價單</div>'+bks.map(bookingCard).join('');
 var quotes=api.quotes();
 var g={w:[],c:[],v:[]};
 quotes.forEach(function(q){ (isExpired(q)?g.v:(q.status==='未確認'?g.w:g.c)).push(q); });
 if(!quotes.length) h+='<section><div class="muted">還沒有報價單。按上面「開新報價單」開始。</div></section>';
 function grp(t,list){ if(!list.length) return ''; return '<div class="muted" style="margin:14px 16px 0;font-weight:700;color:#1F3A5F">'+t+'（'+list.length+'）</div>'+list.map(qCard).join(''); }
 h+=board(g);
 if(0){
  h+='<section style="padding:12px 16px"><div class="sp" id="tgVoid" style="cursor:pointer"><h2>已過期（'+g.v.length+'）</h2><span class="muted">'+(showVoid?'收起 ▲':'展開 ▼')+'</span></div>'
  +(showVoid?'<button class="btn sm sec" id="delAllVoid" style="color:#B91C1C;border-color:#B91C1C">全部刪除（'+g.v.length+' 張）</button>':'')+'</section>';
  if(showVoid) h+=g.v.map(qCard).join('');
 }
 rootEl.innerHTML=h;
 if($('tgPay')) $('tgPay').onclick=function(){showPay=!showPay;renderList()};
 if($('tgVoid')) $('tgVoid').onclick=function(){showVoid=!showVoid;renderList()};
 ['bank','acct','holder'].forEach(function(k){ var el=$('pay_'+k); if(el) el.oninput=function(){ var p=getPay(); p=Object.assign({},p); p[k]=this.value; clearTimeout(payT); payT=setTimeout(function(){setPay(p)},700); }; });
 $('newQ').onclick=function(){draft=newDraft();screen='new';manage=false;step=1;openId=null;renderApp()};
 function baseOf(q){ if(q.calBase!==undefined) return q.calBase; var t=String(q.calTitle||''), tl=tailOf(q.ctc,q.src); if(tl&&t.slice(-(tl.length+1))===' '+tl) t=t.slice(0,-(tl.length+1)); else if(q.src&&t.slice(-(q.src.length+1))===' '+q.src) t=t.slice(0,-(q.src.length+1)); return t; }
 function setTail(q,c,r){ var base=baseOf(q), tl=tailOf(c,r), t=base+(tl?' '+tl:''); Promise.resolve(api.updateQuote(q.token,{ctc:c,src:r,calBase:base,calTitle:t})).then(function(){ return api.calSync?api.calSync(q.id,t):0; }).then(function(){ toast2('已更新，行事曆同步'); }).catch(function(e){ alert2('儲存失敗（'+((e&&e.code)||'錯誤')+'）'); }); }
 rootEl.querySelectorAll('[data-qsrc]').forEach(function(b){ b.onclick=function(){ var p=b.getAttribute('data-qsrc').split('|'), q=find(p[0]); if(q) setTail(q,q.ctc||'',q.src===p[1]?'':p[1]); }; });
 rootEl.querySelectorAll('[data-qctcadd]').forEach(function(b){ b.onclick=function(){ var q=find(b.getAttribute('data-qctcadd')); if(!q) return; var k=addContact(); if(k) setTail(q,k,q.src||''); }; });
 rootEl.querySelectorAll('[data-qctc]').forEach(function(b){ b.onclick=function(){ var p=b.getAttribute('data-qctc').split('|'), q=find(p[0]); if(q) setTail(q,q.ctc===p[1]?'':p[1],q.src||''); }; });
 rootEl.querySelectorAll('[data-ct]').forEach(function(el){ el.onchange=function(){ var q=find(el.getAttribute('data-ct')); if(!q) return; Promise.resolve(api.updateQuote(q.token,{calTitle:el.value.trim(),calBase:(function(){var t=el.value.trim(),tl=tailOf(q.ctc,q.src); return (tl&&t.slice(-(tl.length+1))===' '+tl)?t.slice(0,-(tl.length+1)):t;})()})).then(function(){ return api.calSync?api.calSync(q.id,el.value.trim()):0; }).then(function(){ toast2('行事曆標題已更新'); }).catch(function(e){ alert2('儲存失敗（'+((e&&e.code)||'錯誤')+'）'); }); }; });
 bindBoard(); rootEl.querySelectorAll('[data-tg]').forEach(function(b){b.onclick=function(){var id=b.getAttribute('data-tg'); openSet[id]=!openSet[id]; renderList()}});
 rootEl.querySelectorAll('[data-qmore]').forEach(function(b){b.onclick=function(){ var id=b.getAttribute('data-qmore'); moreSet[id]=!moreSet[id]; renderList(); }});
 rootEl.querySelectorAll('[data-open]').forEach(function(b){b.onclick=function(){ try{ window.open(BASE+find(b.getAttribute('data-open')).token,'_blank'); }catch(e){} }});
 rootEl.querySelectorAll('[data-copy]').forEach(function(b){b.onclick=function(){ var q=find(b.getAttribute('data-copy')); if(q) copyOut(q,'msg',Promise.resolve()); }});
 rootEl.querySelectorAll('[data-copyl]').forEach(function(b){b.onclick=function(){ var q=find(b.getAttribute('data-copyl')); if(q) copyOut(q,'link',Promise.resolve()); }});
 rootEl.querySelectorAll('[data-bk]').forEach(function(b){b.onclick=function(){ var id=b.getAttribute('data-bk'), bk=(api.bookings()||[]).filter(function(x){return x.id===id})[0]; if(!bk) return; draft=bookingDraft(bk); screen='new'; manage=false; step=1; renderApp(); window.scrollTo(0,0); }});
 rootEl.querySelectorAll('[data-bkx]').forEach(function(b){b.onclick=function(){ var id=b.getAttribute('data-bkx'); if(confirm('略過這筆官網預約？之後不會再出現在清單。')) Promise.resolve(api.updateBooking(id,{status:'skipped'})).catch(function(e){ alert2('失敗（'+((e&&e.code)||'錯誤')+'）'); }); }});
 rootEl.querySelectorAll('[data-edit]').forEach(function(b){b.onclick=function(){ var q=find(b.getAttribute('data-edit')); if(!q||!q.form) return; draft=JSON.parse(JSON.stringify(q.form)); draft._edit=q.token; ensureV(draft); screen='new'; manage=false; step=1; renderApp(); window.scrollTo(0,0); }});
 rootEl.querySelectorAll('[data-void]').forEach(function(b){b.onclick=function(){var q=find(b.getAttribute('data-void'));if(q&&confirm('確定把這張報價單設為已過期？客人打開連結會看到「已過期」。')){Promise.resolve(api.updateQuote(q.token,{status:'作廢'})).catch(function(e){ alert2('作廢失敗（'+((e&&e.code)||'錯誤')+'）'); });}}});
 function del(q){ return logQ(q,{out:q.lost?'流失':'過期',reason:q.lost?q.lost.r:'',at:q.lost?tms(q.lost.at):expT(q)}).then(function(){return api.deleteQuote(q.id)}).catch(function(e){ alert2('刪除失敗（'+((e&&e.code)||'錯誤')+'）'); }); }
 rootEl.querySelectorAll('[data-del]').forEach(function(b){b.onclick=function(){var q=find(b.getAttribute('data-del'));if(q&&confirm('確定刪除「'+q.name+'」這張已過期報價單？刪掉就找不回來。')) del(q);}});
 if($('delAllVoid')) $('delAllVoid').onclick=function(){ var vs=api.quotes().filter(function(q){return isExpired(q)}); if(vs.length&&confirm('確定刪除全部 '+vs.length+' 張已過期報價單？刪掉就找不回來。')) vs.reduce(function(p,q){return p.then(function(){return del(q)})},Promise.resolve()); };
}
var payT=null;
function getPay(){ return api.settings().quotePay||{bank:'',acct:'',holder:''}; }
function setPay(p){ api.saveSettings({quotePay:p}); }
function find(id){var qs=api.quotes();for(var i=0;i<qs.length;i++)if(qs[i].id===id)return qs[i];return null}


  loadDefs();
  var style=document.createElement('style'); style.textContent='#qroot{font-size:15px;color:#1E293B;background:#F5F7FA;margin:-12px;padding-bottom:30px} #qroot *{box-sizing:border-box} #qroot .banner{background:#FEF9E7;color:#7A5B00;font-size:12px;line-height:1.6;padding:8px 14px}#qroot section{background:#fff;border-radius:14px;margin:12px;padding:16px;display:flex;flex-direction:column;gap:10px}#qroot h1{margin:0;font-size:20px;color:#1F3A5F}#qroot h2{margin:0;font-size:15px;color:#1F3A5F}#qroot label{font-size:13px;color:#64748B}#qroot input,#qroot textarea{width:100%;min-height:44px;border:1px solid #CBD5E1;border-radius:10px;padding:0 12px;font:inherit;font-size:16px;background:#fff}#qroot textarea{padding:10px 12px;min-height:70px}#qroot .row{display:flex;gap:8px;align-items:center}#qroot .row input{text-align:right}#qroot .chips{display:flex;flex-wrap:wrap;gap:8px}#qroot .chip{min-height:44px;padding:0 14px;border-radius:22px;border:1px solid #CBD5E1;background:#fff;color:#334155;font:inherit;font-size:14px}#qroot .chip.on{background:#1F3A5F;border:2px solid #1F3A5F;color:#fff}#qroot .btn{min-height:50px;border:0;border-radius:12px;background:#1F3A5F;color:#fff;font:inherit;font-size:16px;font-weight:700;width:100%}#qroot .btn:disabled{background:#94A3B8}#qroot .btn.sec{background:#fff;color:#1F3A5F;border:2px solid #1F3A5F}#qroot .btn.sm{min-height:44px;font-size:14px;width:auto;padding:0 14px}#qroot .muted{color:#64748B;font-size:13px;line-height:1.6}#qroot .sp{display:flex;justify-content:space-between;align-items:baseline;gap:10px}#qroot .big{font-size:30px;font-weight:700;color:#1F3A5F}#qroot .box{background:#F8FAFC;border-radius:10px;padding:12px;font-size:13px;line-height:1.7;color:#334155}#qroot .scroll{max-height:200px;overflow:auto;border:1px solid #E2E8F0;border-radius:10px;padding:12px;font-size:13px;line-height:1.8;color:#334155}#qroot .pill{display:inline-block;padding:2px 10px;border-radius:12px;font-size:12px;font-weight:700}#qroot .p0{background:#FEF3C7;color:#92400E}#qroot .p1{background:#DCFCE7;color:#166534}#qroot .p2{background:#E2E8F0;color:#475569}#qroot canvas{width:100%;height:150px;border:2px dashed #94A3B8;border-radius:10px;background:#fff;touch-action:none}#qroot .hint{font-size:12px;color:#B45309}#qroot .card{border:1px solid #E2E8F0;border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:8px}#qroot .hide{display:none!important}#qroot .tight{gap:8px}#qroot input.fl{width:64px!important;flex:none;text-align:center}#qroot .row2{display:flex;gap:8px}#qroot .row2>*{flex:1;min-width:0}#qroot .ymd{display:flex;gap:6px;flex:1.4}#qroot .ymd select{flex:1;min-width:0;padding:0 4px}#qroot .steps{display:flex;gap:8px}#qroot .steps span{flex:1;text-align:center;padding:8px 4px;border-radius:10px;background:#E8ECF3;color:#64748B;font-size:13px;font-weight:700}#qroot .steps span.on{background:#1F3A5F;color:#fff}#qroot select{min-height:44px;border:1px solid #CBD5E1;border-radius:10px;font:inherit;font-size:16px;padding:0 8px;background:#fff}#qroot .tight .row{gap:6px}#qroot .tight .chip{min-height:38px;padding:0 12px}'; document.head.appendChild(style);
  renderApp();
  return { refresh: function(){ loadDefs(); if(screen==='list') renderApp(); } };
}
