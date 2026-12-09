/* lib/jet.js - journal entry tests (ISA (UK) 240). Shared by journals.html and the Excel add-in.
   Pure functions: no network, no storage. */
(function(root){'use strict';
const fmt=v=>v==null||!Number.isFinite(v)?'':(v<0?'('+Math.abs(v).toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2})+')':v.toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2}));
// ---------- values
function money(v){if(typeof v==='number')return v;let s=String(v??'').trim();if(!s)return 0;let neg=false;if(/^\(.*\)$/.test(s)){neg=true;s=s.slice(1,-1)}if(/cr$/i.test(s)){neg=!neg;s=s.replace(/cr$/i,'')}s=s.replace(/dr$/i,'').replace(/[£$€,\s]/g,'');if(s.startsWith('-')){neg=!neg;s=s.slice(1)}const n=parseFloat(s);return Number.isFinite(n)?(neg?-n:n):0}
const MON={jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,nov:11,dec:12};
function pdate(v,dmy){// returns {d:'YYYY-MM-DD', h:hour or null}
 if(v instanceof Date&&!isNaN(v))return{d:ymd(v.getFullYear(),v.getMonth()+1,v.getDate()),h:(v.getHours()||v.getMinutes())?v.getHours()+v.getMinutes()/60:null};
 if(typeof v==='number'&&v>20000&&v<80000){const ms=Math.round((v-25569)*864e5),d=new Date(ms),fr=v%1;return{d:ymd(d.getUTCFullYear(),d.getUTCMonth()+1,d.getUTCDate()),h:fr?fr*24:null}}
 const s=String(v??'').trim();if(!s)return null;let m,y,mo,da,h=null;
 const tm=s.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?/i);if(tm){h=(+tm[1]%12)+(tm[3]&&/pm/i.test(tm[3])?12:(!tm[3]&&+tm[1]===12?12:0))+(+tm[2])/60;if(!tm[3])h=+tm[1]+(+tm[2])/60}
 if((m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)))[y,mo,da]=[+m[1],+m[2],+m[3]];
 else if((m=s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/))){[da,mo]=dmy?[+m[1],+m[2]]:[+m[2],+m[1]];y=+m[3];if(y<100)y+=2000}
 else if((m=s.match(/^(\d{1,2})[\s\-]([A-Za-z]{3,4})[a-z]*[\s\-,]+(\d{2,4})/))){da=+m[1];mo=MON[m[2].toLowerCase()];y=+m[3];if(y<100)y+=2000}
 else return null;if(!mo||mo>12||!da||da>31)return null;return{d:ymd(y,mo,da),h}}
const ymd=(y,m,d)=>`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
const dow=d=>new Date(d+'T00:00:00Z').getUTCDay();
const addDays=(d,n)=>{const x=new Date(d+'T00:00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10)};
const daysBetween=(a,b)=>Math.round((new Date(b+'T00:00:00Z')-new Date(a+'T00:00:00Z'))/864e5);
// England and Wales bank holidays, with substitute days and one-off changes
const BH={};function bankHols(y){if(BH[y])return BH[y];const s=new Set(),add=d=>s.add(d);
 const sub=d=>{const w=dow(d);return w===6?addDays(d,2):w===0?addDays(d,1):d};
 add(sub(ymd(y,1,1)));
 const a=y%19,b=Math.floor(y/100),c=y%100,d=Math.floor(b/4),e=b%4,f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d-g+15)%30,i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,mm=Math.floor((a+11*h+22*l)/451),mon=Math.floor((h+l-7*mm+114)/31),day=((h+l-7*mm+114)%31)+1,easter=ymd(y,mon,day);
 add(addDays(easter,-2));add(addDays(easter,1));
 const firstMon=(m)=>{let d=ymd(y,m,1);while(dow(d)!==1)d=addDays(d,1);return d},lastMon=(m)=>{let d=addDays(ymd(m===12?y+1:y,m===12?1:m+1,1),-1);while(dow(d)!==1)d=addDays(d,-1);return d};
 let earlyMay=firstMon(5),spring=lastMon(5);if(y===2020)earlyMay='2020-05-08';if(y===2012)spring='2012-06-04',add('2012-06-05');if(y===2022)spring='2022-06-02',add('2022-06-03'),add('2022-09-19');if(y===2023)add('2023-05-08');
 add(earlyMay);add(spring);add(lastMon(8));
 const xm=ymd(y,12,25),w=dow(xm);if(w===6){add(ymd(y,12,27));add(ymd(y,12,28))}else if(w===0){add(ymd(y,12,27));add(ymd(y,12,26))}else if(w===5){add(xm);add(ymd(y,12,28))}else{add(xm);add(ymd(y,12,26))}
 return BH[y]=s}

// ---------- the tests (ordinary code)
const TESTS=[['unbal','Doesn’t balance'],['wkend','Weekend posting'],['bhol','Bank holiday posting'],['hours','Out of hours'],['round','Round sum'],['large','Large journal'],['nearye','Around the year end'],['afterye','Posted after the year end'],['backdt','Backdated'],['kw','Keyword in description'],['nodesc','No description'],['fuser','Flagged user'],['ruser','Rarely used user'],['racct','Rarely used account'],['rpair','Unusual account pairing'],['dup','Possible duplicate'],['outp','Date outside the year']];
const TN=Object.fromEntries(TESTS);
function run(ROWS,MAP,O){
 const t0=(typeof performance!=='undefined'?performance:Date).now(),dmy=O.dmy!==false,crPos=!!O.crPositive,M=MAP;
 if(M.jid==null||M.date==null||M.acct==null||(M.amt==null&&M.dr==null&&M.cr==null))return{error:'Choose at least the journal number, posting date, account and amount columns.'};
 let LINES,J,RES;
 const g=(r,k)=>M[k]==null?'':r[M[k]];let bad=0;
 LINES=[];const map=new Map();
 for(let i=0;i<ROWS.length;i++){const r=ROWS[i],pd=pdate(g(r,'date'),dmy);if(!pd){bad++;continue}
  let amt=M.amt!=null&&M.dr==null&&M.cr==null?money(g(r,'amt'))*(crPos?-1:1):money(g(r,'dr'))-Math.abs(money(g(r,'cr')));
  if(M.amt!=null&&(M.dr!=null||M.cr!=null)&&!amt)amt=money(g(r,'amt'))*(crPos?-1:1);
  let hr=pd.h;if(M.time!=null){const tp=pdate('2000-01-01 '+String(g(r,'time')),true);if(tp&&tp.h!=null)hr=tp.h;else if(typeof g(r,'time')==='number')hr=(g(r,'time')%1)*24;else if(g(r,'time') instanceof Date)hr=g(r,'time').getHours()+g(r,'time').getMinutes()/60}
  const ef=M.eff!=null?pdate(g(r,'eff'),dmy):null;
  const L={row:i,jid:String(g(r,'jid')).trim(),d:pd.d,h:hr,eff:ef?ef.d:null,acct:String(g(r,'acct')).trim(),acn:String(g(r,'acn')||'').trim(),desc:String(g(r,'desc')||'').trim(),user:String(g(r,'user')||'').trim(),src:String(g(r,'src')||'').trim(),amt:Math.round(amt*100)/100};
  if(!L.jid)L.jid='(no number) '+L.d;LINES.push(L);
  let j=map.get(L.jid);if(!j){j={id:L.jid,lines:[],dr:0,cr:0,dates:new Set(),users:new Set(),accts:new Set(),hits:new Set(),why:{}};map.set(L.jid,j)}
  j.lines.push(L);if(L.amt>0)j.dr+=L.amt;else j.cr-=L.amt;j.dates.add(L.d);if(L.user)j.users.add(L.user);j.accts.add(L.acct)}
 J=[...map.values()];
 const ys=O.ys||'',ye=O.ye||'',thr=O.thr??null,rnd=O.rnd??null,nye=O.nye??5,bkd=O.bkd??30,h1=O.h1??7,h2=O.h2??20,rare=O.rare??3;
 const kws=String(O.kw||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean),fus=String(O.users||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
 const kwRe=kws.length?new RegExp('\\b('+kws.map(k=>k.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s+')).join('|')+')\\b','i'):null;
 const hasTime=LINES.some(l=>l.h!=null),hasUser=M.user!=null,hasEff=M.eff!=null;
 // counts for rarity
 const uCount=new Map(),aCount=new Map(),pairCount=new Map(),dupKey=new Map();
 for(const j of J){for(const u of j.users)uCount.set(u,(uCount.get(u)||0)+1);for(const a of j.accts)aCount.set(a,(aCount.get(a)||0)+1);
  const drA=[...new Set(j.lines.filter(l=>l.amt>0).map(l=>l.acct))].sort(),crA=[...new Set(j.lines.filter(l=>l.amt<0).map(l=>l.acct))].sort();
  j.pairs=[];if(drA.length*crA.length<=25)for(const a of drA)for(const b of crA){const k=a+' → '+b;j.pairs.push(k);pairCount.set(k,(pairCount.get(k)||0)+1)}
  j.dk=[...j.dates][0]+'|'+Math.round(j.dr*100)+'|'+[...j.accts].sort().join(',');dupKey.set(j.dk,(dupKey.get(j.dk)||0)+1)}
 const hit=(j,k,w)=>{j.hits.add(k);if(w&&!j.why[k])j.why[k]=w};
 for(const j of J){const d0=[...j.dates].sort();
  const diff=Math.round((j.dr-j.cr)*100)/100;if(Math.abs(diff)>=0.01)hit(j,'unbal',`Debits less credits ${fmt(diff)}`);
  for(const d of d0){const w=dow(d);if(w===0||w===6)hit(j,'wkend',`${w===0?'Sunday':'Saturday'} ${d}`);if(bankHols(+d.slice(0,4)).has(d))hit(j,'bhol',`Bank holiday ${d}`)}
  if(hasTime)for(const l of j.lines)if(l.h!=null&&(l.h<h1||l.h>=h2)){hit(j,'hours',`Posted at ${String(Math.floor(l.h)).padStart(2,'0')}:${String(Math.round((l.h%1)*60)).padStart(2,'0')}`);break}
  if(rnd)for(const l of j.lines){const a=Math.abs(l.amt);if(a>=rnd&&Math.abs(a/rnd-Math.round(a/rnd))<1e-9){hit(j,'round',`${fmt(a)} to ${l.acct}`);break}}
  if(thr!=null&&j.dr>=thr)hit(j,'large',`Debits ${fmt(j.dr)}`);
  if(ye)for(const d of d0){const n=daysBetween(ye,d);if(Math.abs(n)<=nye){hit(j,'nearye',n===0?'On the year end':`${Math.abs(n)} day${Math.abs(n)===1?'':'s'} ${n<0?'before':'after'} the year end`);break}}
  if(ye&&hasEff)for(const l of j.lines){if(l.eff&&l.eff<=ye&&l.d>ye){hit(j,'afterye',`Posted ${l.d} with effective date ${l.eff}`);break}}
  if(hasEff)for(const l of j.lines){if(l.eff){const n=daysBetween(l.eff,l.d);if(n>bkd){hit(j,'backdt',`Posted ${n} days after its effective date ${l.eff}`);break}}}
  if(ye&&!hasEff&&d0.some(d=>d>ye))hit(j,'afterye',`Posted ${d0.find(d=>d>ye)} (no effective date in the file)`);
  if(ys&&d0.some(d=>d<ys))hit(j,'outp',`Posted ${d0[0]}, before the year start`);
  if(kwRe)for(const l of j.lines){const m=l.desc.match(kwRe);if(m){hit(j,'kw',`“${m[0]}” in “${l.desc.slice(0,60)}”`);break}}
  if(M.desc!=null&&j.lines.every(l=>!l.desc))hit(j,'nodesc','');
  for(const u of j.users){if(fus.some(f=>u.toLowerCase()===f||u.toLowerCase().includes(f)))hit(j,'fuser',u);if(uCount.get(u)<=rare)hit(j,'ruser',`${u} posted ${uCount.get(u)} journal${uCount.get(u)===1?'':'s'}`)}
  for(const a of j.accts)if(aCount.get(a)<=rare){hit(j,'racct',`${a} used in ${aCount.get(a)} journal${aCount.get(a)===1?'':'s'}`);break}
  const rp=j.pairs.find(p=>pairCount.get(p)<=Math.max(1,Math.min(rare,2))&&J.length>50);if(rp&&!j.hits.has('unbal'))hit(j,'rpair',`Dr ${rp.replace(' → ',', Cr ')} (${pairCount.get(rp)}×)`);
  if(dupKey.get(j.dk)>1&&j.dr>0)hit(j,'dup',`${dupKey.get(j.dk)} journals on ${d0[0]} for ${fmt(j.dr)} to the same accounts`);
  j.score=j.hits.size;j.date=d0[0];j.desc=(j.lines.find(l=>l.desc)||{}).desc||''}
 // completeness and Benford
 const tdr=J.reduce((s,j)=>s+j.dr,0),tcr=J.reduce((s,j)=>s+j.cr,0),dates=LINES.map(l=>l.d).sort();
 const fd=Array(10).fill(0);let nb=0;for(const l of LINES){const a=Math.abs(l.amt);if(a>=10){fd[+String(Math.floor(a))[0]]++;nb++}}
 const ben=[1,2,3,4,5,6,7,8,9].map(d=>{const e=Math.log10(1+1/d),o=nb?fd[d]/nb:0,z=nb?(Math.abs(o-e)-1/(2*nb))/Math.sqrt(e*(1-e)/nb):0;return{d,n:fd[d],o,e,z}});
 const mad=ben.reduce((s,b)=>s+Math.abs(b.o-b.e),0)/9;
 RES={t:Math.round((typeof performance!=='undefined'?performance:Date).now()-t0),bad,tdr,tcr,from:dates[0],to:dates[dates.length-1],ctl:O.ctl??null,hasTime,hasUser,hasEff,ben,mad,nb,settings:{ys,ye,thr,rnd,nye,bkd,h1,h2,rare,kws:kws.join(', '),fus:fus.join(', ')}};
 return{LINES,J,RES}}
function flaggedRows(J,REV){REV=REV||{};const CONC={sel:'Selected for testing',ok:'Tested: supported, no issue',iss:'Tested: issue found',na:'Not selected (low risk, explain)'};return J.filter(j=>j.score>0).sort((a,b)=>b.score-a.score||b.dr-a.dr).map(j=>{const rv=REV[j.id]||{};return{'Score':j.score,'Journal':j.id,'Posting date':j.date,'User':[...j.users].join(', '),'Debits':Math.round(j.dr*100)/100,'Credits':Math.round(j.cr*100)/100,'Lines':j.lines.length,'Accounts':[...j.accts].join(', '),'Description':j.desc,'Tests hit':[...j.hits].map(k=>TN[k]).join('; '),'Details':Object.entries(j.why).filter(([,v])=>v).map(([k,v])=>TN[k]+': '+v).join('; '),'Reviewer conclusion':rv.c?CONC[rv.c]:'','Reviewer note':rv.n||''}})}
// column auto-mapping, shared with the add-in
const FIELDS=[['jid','Journal number',/journal|jnl|entry ?(no|num|id)|trans(action)? ?(no|num|id)|voucher|document ?no|batch|^ref|^no\.?$/i,1],['date','Posting date',/(post|entry|input|created|system|keyed).*date|date.*(post|entered|created)|^date$|^posted/i,1],['time','Posting time (optional)',/time/i],['eff','Effective / transaction date (optional)',/effective|trans(action)? date|doc(ument)? date|gl date|period date|value date/i],['acct','Account code',/account ?(code|no|num)|nominal ?(code|account|no)?$|^account$|gl ?(code|account)|a\/c|^n\/?c$/i,1],['acn','Account name (optional)',/account ?name|nominal ?name|account desc/i],['desc','Description',/desc|narrat|details|memo|text|comment|particular/i],['dr','Debit',/^debit|^dr\b|debit amount/i],['cr','Credit',/^credit|^cr\b|credit amount/i],['amt','Signed amount (if no debit/credit)',/^amount|^value|^net|^balance|amount/i],['user','User (optional)',/user|posted ?by|created ?by|entered ?by|operator|preparer|initials/i],['src','Source / type (optional)',/source|^type|journal type|module|ledger/i]];
function autoMap(HEAD){const used=new Set(),MAP={};for(const [k,,re] of FIELDS){const i=HEAD.findIndex((h,i)=>!used.has(i)&&re.test(h)&&!(k==='date'&&/effective|trans/i.test(h))&&!(k==='amt'&&/debit|credit/i.test(h))&&!(k==='desc'&&/account/i.test(h)));if(i>=0){MAP[k]=i;used.add(i)}}return MAP}
function findHeader(rows){let h=rows.findIndex(r=>r.filter(c=>typeof c==='string'&&/[a-z]/i.test(c)).length>=3);return h<0?0:h}

root.FQJet={run,money,pdate,bankHols,TESTS,TN,flaggedRows,FIELDS,autoMap,findHeader,fmt};
})(typeof window!=='undefined'?window:globalThis);
