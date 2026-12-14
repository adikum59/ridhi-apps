/* ============================ Management · Dashboard (MIS) ============================
 * The MIS dashboard: goals, headline numbers, sales mix, daily sales, ads, stock, customers, operations.
 * Until 10 Dec 2026 this was a page of its own, public/mis.html, shown here inside an <iframe>. Umesh asked for
 * the frame gone and the file deleted, so the page now lives in Sellora: markup in src/index.html (#mis), look in
 * src/styles.css (every rule scoped under #mis), and the code here.
 *
 * WHY THE WRAPPER: the files of src/app are joined into ONE module with ONE scope, and this code has 119 top-level
 * names of its own — $, m, sum, days, draw among them — which Sellora also uses. The iframe used to keep them apart;
 * this function does it now. Nothing escapes except window.MIS_BOOT. Keep it that way: a name let out here would
 * quietly take over Sellora's.
 *
 * WHY IT DOES NOT START ITSELF: ensureMis() (core/nav.js) calls MIS_BOOT the first time the Dashboard tab is opened,
 * so a visit that never goes there costs nothing but the parsing. After that it re-reads every 5 minutes on its own.
 * The handlers below are attached as this file is read — the markup is already in the page, the script is the last
 * thing before </body>. */
window.MIS_BOOT = (function () {
const $=id=>document.getElementById(id);
const sh=(d,n)=>new Date(Date.parse(d+'T12:00:00Z')+n*864e5).toISOString().slice(0,10);
const days=(a,b)=>{const o=[];for(let d=a;d<=b;d=sh(d,1))o.push(d);return o};
const m=n=>{const a=Math.abs(n),s=n<0?'−':'';return s+'$'+(a>=1e6?(a/1e6).toFixed(2)+'M':a>=1e4?Math.round(a/1e3)+'k':a>=1e3?(a/1e3).toFixed(1)+'k':Math.round(a))};
const nn=n=>Math.round(n).toLocaleString(),pc=x=>isFinite(x)?Math.round(x*100)+'%':'—',gr=(a,b)=>b>0?a/b-1:NaN;
const chg=(g,good=1)=>isFinite(g)?`<span style="color:${(g>=0)==!!good?'#3a8a61':'#b9493e'}">${g>=0?'↗':'↘'} ${Math.abs(g*100).toFixed(1)}%</span>`:'<span style="opacity:.7">new</span>';
let PD,HI,BR='all',CH='all',TAB='all';
const BRS=()=>BR=='all'?['SP','CPC']:[BR],CHS=()=>CH=='all'?['amazon','shopify']:[CH];
// Financial year: April – March. fyOf('2026-12-01') → 1 Apr 2026 – 31 Mar 2027, "2026–27". FY quarters: Apr–Jun = Q1 … Jan–Mar = Q4.
const fyOf=T=>{const y=+T.slice(0,4),s=+T.slice(5,7)>=4?y:y-1;return{a:s+'-04-01',e:(s+1)+'-03-31',name:s+'–'+String(s+1).slice(2)}};
const fyQ=mo=>Math.floor(((mo-4+12)%12)/3)+1;

/* WHEN LAST YEAR IS NOT A GOAL. Every goal on this page is the same days last year × 2. That only means
 * something if there WAS a last year: when the year-ago figure is a sliver of what we are doing now it is a
 * hole in the history — a channel that had not started, a feed that began mid-year — and doubling it gives a
 * target we clear by thousands of per cent. Oct–Dec 2024 holds $13k against that quarter's $2.33M, and the
 * strip duly showed a green "on goal · 8,979%" for it.
 *
 * One rule, one number, for the strip, the standing line, the month rows and the goal bars, so they cannot
 * drift apart and grey the same period in one place while praising it in another: under a tenth of what we did
 * ourselves there is no comparison to make, so say so and show no bar. A tenth sits far below any real growth
 * (this business runs about 1.4× year on year), so it catches missing data and not a good period.
 *
 * It takes the RAW year-ago figure, never the doubled goal. The goal bars used to test the doubled one against
 * 5%, which was 2.5% of the year-ago figure — stricter than everywhere else, and easy to misread as looser. */
const THIN=.1,noLY=(ly,now)=>!(ly>0)||ly<now*THIN;
// Each card can show its own brand (Total / Ridhi / CPC); until it is changed it follows the page's switch.
const CB={};
function as(k,f){const s=BR;BR=CB[k]||BR;try{f()}finally{BR=s}}
const BNAME={all:'Total',SP:'Ridhi',CPC:'CPC'};
// each card with a dropdown says whose numbers it shows in front of its title: "Ridhi · Goals", "CPC · Daily sales"
function syncCB(){document.querySelectorAll('select.cb').forEach(x=>{const v=CB[x.dataset.k]||BR;x.value=v;x.classList.toggle('own',!!CB[x.dataset.k]&&CB[x.dataset.k]!=BR);
 const h=x.parentElement.querySelector('h2,b');if(h){h.dataset.br=BNAME[v];h.classList.toggle('brx',v!='all')}})}
const key=(b,ch)=>ch=='amazon'?b:(b=='SP'?'SHOP':'SHOP_CPC'),ly=d=>sh(d,-364);
function dayVal(b,ch,d){if(d===PD.day){const L=(((PD.hours||{})[b]||{})[ch]||{}).now||[];return L.reduce((t,x)=>({s:t.s+(+x[3]||0),u:t.u+(+x[2]||0),o:t.o+(+x[1]||0)}),{s:0,u:0,o:0})}
 const a=(HI.d[key(b,ch)]||{})[d];let r=a?{s:+a[0]||0,u:+a[1]||0,o:+a[2]||0}:{s:0,u:0,o:0};if(ch=='shopify'){const bd=((HI.bd||{})[b]||{})[d];if(bd)r.s=+bd[6]||r.s}return r}
function sum(a,e,brs=BRS(),chs=CHS()){const t={s:0,u:0,o:0};days(a,e).forEach(d=>brs.forEach(b=>chs.forEach(c=>{const v=dayVal(b,c,d);t.s+=v.s;t.u+=v.u;t.o+=v.o})));return t}
const sumLY=(a,e,brs,chs)=>sum(ly(a),ly(e),brs,chs);
const hourPT=()=>new Date().toLocaleString('en-US',{timeZone:'America/Los_Angeles',hour:'numeric',hour12:false})|0;
function lyToday(brs=BRS(),chs=CHS()){const h=hourPT();let s=0,w=0,o=0,u=0;brs.forEach(b=>chs.forEach(c=>((((PD.hours||{})[b]||{})[c]||{}).ly||[]).forEach(x=>{w+=+x[3]||0;if(+x[0]<=h){s+=+x[3]||0;o+=+x[1]||0;u+=+x[2]||0}})));return{s,w,h,o,u}}
// Last year's same days for a range; when the range ends today, last year's today is cut to the same Pacific hour.
function lySum(a,e,brs=BRS(),chs=CHS()){const T=PD.day;if(e<T)return sumLY(a,e,brs,chs);const t=a<T?sumLY(a,sh(T,-1),brs,chs):{s:0,u:0,o:0},l=lyToday(brs,chs);return{s:t.s+l.s,u:t.u+l.u,o:t.o+l.o}}
// The period picked at the top: its days, its name, and the days its chart shows (with the period shaded).
let PER='month';
function rangeOf(T){const Y=sh(T,-1),dow=(new Date(T+'T12:00:00Z').getUTCDay()+6)%7,mon=T.slice(0,8)+'01',qm=Math.floor((+T.slice(5,7)-1)/3)*3+1,qtr=T.slice(0,5)+String(qm).padStart(2,'0')+'-01',yr=fyOf(T).a;
 // charts stop at yesterday (whole days): today's half-day would look like a drop
 const upto=s=>s<=Y?days(s,Y):days(sh(Y,-13),Y);
 const R={day:{a:T,e:T,label:'today so far',chart:days(sh(Y,-13),Y),chartLabel:'last 14 whole days'},yday:{a:Y,e:Y,label:'yesterday',chart:days(sh(Y,-13),Y),chartLabel:'last 14 days'},
  week:{a:sh(T,-dow),e:T,label:dow?'this week (Mon – today)':'this week (Monday, today)',chart:days(sh(T,-dow-21),Y),chartLabel:'last 4 weeks'},month:{a:mon,e:T,label:'this month',chart:upto(mon),chartLabel:'this month'},
  quarter:{a:qtr,e:T,label:'this quarter (Q'+fyQ(qm)+')',chart:upto(qtr),chartLabel:'this quarter'},year:{a:yr,e:T,label:'this FY '+fyOf(T).name,chart:upto(yr),chartLabel:'this financial year'}};
 // a tile clicked in the breakdown strip: that day / week / month on its own
 if(PER=='custom'&&CUSTOM){const e=CUSTOM.e>T?T:CUSTOM.e,ce=e<=Y?e:Y,n=Math.max(13,days(CUSTOM.a,ce).length-1);return{a:CUSTOM.a,e,label:CUSTOM.label,chart:days(sh(ce,-n),ce),chartLabel:days(CUSTOM.a,e).length>1?CUSTOM.label:'the 14 days to '+CUSTOM.label}}
 return R[PER]||R.month}
let CUSTOM=null,STRIP_FROM='month';
/* ---------- the breakdown strip ----------
 * Each tile: sales, orders, and an underline against its goal (same days last year × 2): green on goal, amber
 * close (85–100%), red below; grey when last year had no sales. Click a tile to see it on its own.
 *
 * EVERY STRIP IS A ROLLING WINDOW ENDING TODAY — the last 14 days, 7 days, 6 weeks, 6 quarters, 12 months. It is
 * NOT a slice of the chosen period any more (Umesh, 10 Dec 2026: "show previous things, not just this — fill
 * the page"). Until then each strip broke the chosen period into its own buckets, and on 10 Dec "This month"
 * therefore had two week tiles and two-thirds of the row empty, because the weeks that had not started were
 * left out and nothing took their place. Running the window backwards instead fills the row every day of the
 * month AND is the more useful read: the week in progress sits beside the five weeks you would judge it by,
 * not alone next to white space.
 *
 * So the strip answers "how have the last N looked?", while the big numbers above answer "how is the chosen
 * period doing?". The counts (14, 7, 6, 6, 12) are the ones drawStrip's column maths below is built for, so
 * the rows always divide evenly — change one and check that too. The bucket in progress is clamped to today
 * for both its own sales and its goal, so it is never compared against a full week or month. */
function stripTiles(T){const dow=(new Date(T+'T12:00:00Z').getUTCDay()+6)%7;
 const wd=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{weekday:'short'}),mn=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short'});
 const dayTile=d=>({a:d,e:d,top:wd(d),big:String(+d.slice(8)),label:wd(d)+' '+dn(d)});
 // first day of the month k months before T; January carries the year so the rollover is readable
 const monthBack=k=>new Date(Date.UTC(+T.slice(0,4),+T.slice(5,7)-1-k,1)).toISOString().slice(0,10);
 const monthTile=a=>({a,e:endOf(a,1),top:'Q'+fyQ(+a.slice(5,7)),big:mn(a)+(+a.slice(5,7)==1?' ’'+a.slice(2,4):''),label:new Date(a+'T12:00:00Z').toLocaleDateString('en-US',{month:'long',year:'numeric'})});
 const from=PER=='custom'?STRIP_FROM:PER;
 if(from=='day'||from=='yday')return{title:'Last 14 days',tiles:days(sh(T,-13),T).map(dayTile)};
 if(from=='week')return{title:'Last 7 days, day by day',tiles:days(sh(T,-6),T).map(dayTile)};
 if(from=='month'){const w0=sh(T,-dow),out=[];
  for(let k=5;k>=0;k--){const a=sh(w0,-7*k),e=sh(a,6);
   out.push({a,e,top:k==0?'This week':k==1?'Last week':k+' wks ago',
    big:(+a.slice(8))+(mn(a)==mn(e)?'':' '+mn(a))+'–'+(+e.slice(8))+' '+mn(e),label:'week of '+dn(a)})}
  return{title:'Last 6 weeks, week by week',tiles:out}}
 // Quarters, not months (Umesh, 10 Dec 2026). Every other window is a whole number of its own unit — 7 days is
 // a week, 12 months is an FY — but six months is two quarters cut into month tiles: neither this quarter broken
 // down nor the quarters before it to compare against. Six quarters is a year and a half of them, side by side.
 if(from=='quarter'){const out=[],q0=Math.floor((+T.slice(5,7)-1)/3)*3;
  for(let k=5;k>=0;k--){const a=new Date(Date.UTC(+T.slice(0,4),q0-3*k,1)).toISOString().slice(0,10),e=endOf(a,3),F=fyOf(a),q='Q'+fyQ(+a.slice(5,7));
   out.push({a,e,top:F.name.slice(2),big:q,label:q+' FY '+F.name+' · '+mn(a)+'–'+mn(e)+' '+e.slice(0,4)})}
  return{title:'Last 6 quarters, quarter by quarter',tiles:out}}
 if(from=='year'){const out=[];for(let k=11;k>=0;k--)out.push(monthTile(monthBack(k)));return{title:'Last 12 months, month by month',tiles:out}}
 return null}
/* ---------- where we stand ----------
 * One line that answers "are we at goal?" for whichever period is chosen, above the numbers rather than buried
 * among them (Umesh, 10 Dec 2026). A verdict, the two figures it comes from, and a band showing where we sit
 * between behind and ahead — the same three zones and the same colours as the strip legend, so the page says
 * "on goal / close / below" in one language throughout.
 *
 * The goal is the pace goal: the same days LAST YEAR × 2, not the whole period's. Comparing a month ten days in
 * against a full month's target would read as failing every month until the last week of it.
 *
 * The band runs 0 – 150% of that goal. Past 150 the pin stops at the end and the verdict carries the real
 * figure, so one freak period cannot squash the scale that the ordinary ones are read on. */
function drawStand(){const host=$('stand');if(!host)return;
 if(PER=='events'){host.style.display='none';return}
 host.style.display='';
 // Today takes its last-year figure from lyToday(), which is last year's same day UP TO THIS HOUR, exactly as
 // the Goals card does. lySum(T,T) would be the whole of that day, so at 7am today would always read as failing.
 const T=PD.day,R=rangeOf(T),v=sum(R.a,R.e).s,l=PER=='day'?lyToday().s:lySum(R.a,R.e).s,
  // same thin-history guard as the strip and the months chart: under a tenth of what we did, last year is a gap
  // in the data, not a target. Say so plainly instead of printing a four-digit percentage.
  thin=noLY(l,v),g=thin?0:l*2,p=g?v/g:NaN,
  early=PER=='day'&&hourPT()<8,
  k=!g||early?'none':p>=1?'ok':p>=.85?'mid':'low',
  // "early" is tested BEFORE "no goal": just after midnight both are true, because neither this year nor last
  // has sold anything yet, and "no goal to measure against" would blame the data for what is only the hour.
  say=early?'Too early in the day to judge':!g?'No goal to measure against':
   p>=1?'On goal — '+Math.round((p-1)*100)+'% ahead of pace':
   (p>=.85?'Close — ':'Behind — ')+Math.round((1-p)*100)+'% short of pace',
  // 85% and 100% of the goal, as a share of the 0–150% band
  z1=85/150*100,z2=100/150*100,pin=Math.max(0,Math.min(100,p/1.5*100));
 host.innerHTML=`<div class="stand ${k}">
  <div class="sh"><b>Where we stand</b><span class="s">goal = same days last year × 2</span></div>
  <div class="vd"><span class="dot"></span>${say}</div>
  <div class="nums"><div><div class="s">Sales ${R.label}</div><b>${m(v)}</b></div>`+
  (g?`<div class="ar" aria-hidden="true">→</div><div><div class="s">Goal by now</div><b>${m(g)}</b></div>
  <div class="pct"><div class="s">of pace</div><b>${pc(p)}</b></div>`:
  `<div class="note s">last year has almost nothing for these days — nothing to compare against</div>`)+`</div>`+
  (g&&!early?`<div class="band"><i class="z low" style="width:${z1}%"></i><i class="z mid" style="width:${z2-z1}%"></i><i class="z ok" style="width:${100-z2}%"></i>
   <b class="tick" style="left:${z2}%"></b><b class="pin" style="left:${pin}%"></b></div>
  <div class="bl"><span>Behind<span class="bx"> under 85%</span></span><span>Close</span><span>On goal<span class="bx"> from 100%</span></span></div>`:'')+
 `</div>`}
function drawStrip(){const T=PD.day,S=PER=='events'?null:stripTiles(T),w=$('stripW');if(!S){w.style.display='none';return}w.style.display='';$('stT').textContent=S.title;
 const R=rangeOf(T);
 // Nothing that has not started is ever drawn (Umesh, 10 Dec 2026: show what happened, not what would be).
 // stripTiles now runs backwards from today, so this filter has nothing left to drop — it stays as the guard
 // that keeps that promise if a window is ever changed to run forwards again.
 const tiles=S.tiles.filter(t=>t.a<=T);
 $('strip').innerHTML=tiles.map((t,i)=>{const e=t.e>T?T:t.e;
  // A goal is last year's same days × 2. When last year holds almost nothing for this window that figure is not
  // a goal, it is a hole in the history: Oct–Dec 2024 has $13k against that quarter's $2.33M, which drew a green
  // "on goal · 8,979%" badge once the strip started reaching back into 2025. Under a tenth of what the bucket
  // itself did there is no comparison to make, so drop the goal and let the tile go grey — the same thing it
  // already does when last year is empty, and read the same way: no bar to judge, no claim made. Ten per cent is
  // deliberately far below any real growth (this business runs about 1.4× year on year), so it catches missing
  // history and not a good quarter. (Umesh, 10 Dec 2026.)
  const v=sum(t.a,e),l=lySum(t.a,e),g=noLY(l.s,v.s)?0:l.s*2,p=g?v.s/g:NaN,col=!g?'#cbd5e1':p>=1?'#22a160':p>=.85?'#e0a030':'#e06a5f',on=t.a==R.a&&e==R.e;
  return`<button class="st ${on?'on':''}" style="--i:${i}" data-a="${t.a}" data-e="${t.e}" data-l="${t.label}" title="${t.label}: ${m(v.s)}${g?' · goal '+m(g)+' · '+pc(p):''}"><div class="a">${t.top}</div><div class="b">${t.big}</div><div class="c"><span class="cs">${m(v.s)}</span><span class="co"> · ${nn(v.o)} orders</span></div><div class="u"><i style="background:${col}" data-w="${g?Math.min(100,p*100):100}"></i></div></button>`}).join('');
 requestAnimationFrame(()=>requestAnimationFrame(()=>$('strip').querySelectorAll('.u i').forEach(i=>i.style.width=i.dataset.w+'%')));
 // on a phone the tiles sit in a grid (no sideways scrolling): 3 tiles → 3 across, 6 → 3, 7 → 4, 12 → 4, 14 → 5
 // (tablet: --tcols — 14 days in 7 across, 12 months in 6)
 // rows always even: 14 days = 2 rows of 7 (each column is one weekday), a week = 7, 12 months = 3 rows of 4, 5 weeks = 5
 // Desktop lays the tiles out as 1fr columns. The rolling windows always deliver 6, 7, 12 or 14 tiles, so the
 // row divides evenly and fills. --cap is the old safety net from when a strip could come back with one or two
 // tiles and 1fr would have blown a single card up to 1,400px: under six, cap the track and let them sit from
 // the left instead. Nothing reaches it today; it stays so a future short window cannot look broken.
 { const n=tiles.length,c=n<=7?n:n==14?7:n==12?4:Math.ceil(n/2),st=$('strip');st.style.setProperty('--cols',c);st.style.setProperty('--tcols',n==12?6:c);st.dataset.cols=c;
   if(n<=5)st.style.setProperty('--cap','260px');else st.style.removeProperty('--cap') }
 const on=$('strip').querySelector('.st.on');if(on&&getComputedStyle($('strip')).gridAutoFlow.startsWith('column'))on.scrollIntoView({block:'nearest',inline:'nearest'});
 $('strip').querySelectorAll('.st[data-a]').forEach(b=>b.onclick=()=>{if(PER!='custom')STRIP_FROM=PER;PER='custom';CUSTOM={a:b.dataset.a,e:b.dataset.e,label:b.dataset.l};
  $('per').querySelectorAll('button').forEach(x=>x.classList.remove('on'));draw()})}
// Amazon's US shopping events (the same list as the live page). [first day, last day], Pacific dates.
const EVENTS=[{name:'Big Spring Sale',what:'7 days · open to all shoppers',d:{2025:['2025-03-25','2025-03-31'],2026:['2026-03-25','2026-03-31']}},
 {name:'Prime Day',what:'4 days · Prime members only',d:{2025:['2025-07-08','2025-07-11'],2026:['2026-06-23','2026-06-26']}},
 {name:'Prime Big Deal Days',what:'2 days · Prime members, early holiday deals',d:{2025:['2025-10-07','2025-10-08'],2026:['2026-10-06','2026-10-07']}},
 {name:'Black Friday Week & Cyber Monday',what:'12 days · Thanksgiving, Black Friday, Cyber Monday',d:{2025:['2025-11-20','2025-12-01'],2026:['2026-11-19','2026-11-30']}}];
const dn=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric'});
function drawEvents(){const T=PD.day,Y=+T.slice(0,4);
 const cards=EVENTS.map(ev=>{const[a,b]=ev.d[Y]||[],[la,lb]=ev.d[Y-1]||[];if(!a)return null;const all=days(a,b),n=all.length,done=all.filter(d=>d<=T),k=done.length,state=T<a?'soon':T>b?'done':'live';
  const lyd=la?days(la,lb):[],cmp=state=='live'?lyd.slice(0,k):lyd,ty=done.reduce((t,d)=>{const v=sum(d,d);t.s+=v.s;t.o+=v.o;return t},{s:0,o:0}),lt=cmp.reduce((t,d)=>t+sum(d,d).s,0),lall=lyd.reduce((t,d)=>t+sum(d,d).s,0);
  const base=sum(sh(a,-14),sh(a,-1)).s/14,perDay=k?ty.s/k:0,ad=ads(a,state=='done'?b:T),spend=ad.sp+ad.meta,g=gr(ty.s,lt),best=done.map(d=>[d,sum(d,d).s]).sort((p,q)=>q[1]-p[1])[0];
  const vals=all.map(d=>d<=T?sum(d,d).s:null),lv=lyd.map(d=>sum(d,d).s),mx=Math.max(1,...vals.filter(v=>v!=null),...lv),slots=Math.max(n,lyd.length),W=420,H=90,sl=W/slots,bw=Math.min(16,sl/2.6);
  let svg=`<svg viewBox="0 0 ${W} ${H+16}" style="width:100%;height:110px">`;for(let i=0;i<slots;i++){const x=sl*i+sl/2;if(lv[i]!=null)svg+=`<rect x=${x-bw-1} y=${H-lv[i]/mx*H} width=${bw} height=${lv[i]/mx*H} rx=3 fill="#e9c98d"><title>Last year day ${i+1}: ${m(lv[i])}</title></rect>`;if(vals[i]!=null)svg+=`<rect x=${x+1} y=${H-vals[i]/mx*H} width=${bw} height=${vals[i]/mx*H} rx=3 fill="#4867b5"><title>${dn(all[i])}: ${m(vals[i])}</title></rect>`;if(i<n&&n<=14)svg+=`<text x=${x} y=${H+13} text-anchor=middle font-size=10 fill="#64748b">${all[i].slice(8)}</text>`}svg+='</svg>';
  const pill=state=='live'?`<span style="background:#fdecea;color:#cf5a4e" class="evp">Live · day ${k} of ${n}</span>`:state=='done'?'<span style="background:#eef1f6;color:#475569" class="evp">Finished</span>':`<span style="background:#eef2ff;color:#4867b5" class="evp">In ${Math.round((Date.parse(a)-Date.parse(T))/864e5)} days</span>`;
  const nums=state=='soon'?[['Last year’s event',m(lall),la?dn(la)+' – '+dn(lb):''],['Last year per day',lyd.length?m(lall/lyd.length):'—',''],['Our normal day now',m(base),'average of the last 14 days'],['Starts',dn(a),n+' days']]
   :[['Sales'+(state=='live'?' so far':''),m(ty.s),nn(ty.o)+' orders'],['vs last year',isFinite(g)?(g>=0?'+':'')+Math.round(g*100)+'%':'new','last year '+m(lt)],['Lift vs a normal day',base&&k?(perDay/base).toFixed(1)+'×':'—',m(perDay)+'/day vs '+m(base)+'/day'],['Ad spend · TACoS',spend?m(spend):'—',spend&&ty.s?'TACoS '+pc(spend/ty.s):'no ad figures']];
  return{state,a,html:`<div class="card c6"><div class="hd"><div><h2>${ev.name}</h2><div class="s">${dn(a)} – ${dn(b)} · ${ev.what}</div></div>${pill}</div>
   <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px">${nums.map((x,i)=>`<div style="background:#f6f7fb;border-radius:12px;padding:9px 10px"><div class="s">${x[0]}</div><div style="font-size:19px;font-weight:800;${i==1&&state!='soon'?'color:'+(g>=0?'#3f9a6b':'#cf5a4e'):''}">${x[1]}</div><div class="s">${x[2]}</div></div>`).join('')}</div>
   ${state=='soon'?'':svg+`<div class="s">Blue = this year, yellow = last year (${la?dn(la)+' – '+dn(lb):'—'})${best?' · best day '+dn(best[0])+' '+m(best[1]):''}</div>`}</div>`}}).filter(Boolean);
 const ord={live:0,soon:1,done:2};cards.sort((p,q)=>ord[p.state]-ord[q.state]||(p.state=='done'?q.a.localeCompare(p.a):p.a.localeCompare(q.a)));$('evs').innerHTML=cards.map(c=>c.html).join('')}
function ads(a,e,brs=BRS()){const t={i:0,c:0,sp:0,o:0,s:0,meta:0,mv:0,type:{sp:[0,0,0,0,0],sb:[0,0,0,0,0],sd:[0,0,0,0,0]}};
 days(a,e).forEach(d=>brs.forEach(b=>{const x=(HI.ads[b]||{})[d];if(x&&CH!='shopify'){t.i+=x[0];t.c+=x[1];t.sp+=x[2];t.o+=x[3];t.s+=x[4]}const A=(PD.ads||{})[b]||{};
  if(CH!='shopify')['sp','sb','sd'].forEach(k=>{const y=(A[k]||{})[d];if(y)y.forEach((v,i)=>t.type[k][i]+=+v||0)});const M=(A.meta||{})[d];if(M&&CH!='amazon'){t.mi=(t.mi||0)+(+M[0]||0);t.mc=(t.mc||0)+(+M[1]||0);t.meta+=+M[2]||0;t.mp=(t.mp||0)+(+M[3]||0);t.mv+=+M[4]||0}}));return t}
// ---- tabs: one line saying what the tab answers, and "coming" cards for what the backend does not collect yet ----
const INTRO={amazon:'<b>Amazon</b> — sales, ads, goals, returns, stock and account health for Amazon only.',
 shop:'<b>Shopify</b> — the store’s own sales breakdown, what Meta (Facebook / Instagram) ads brought back, customers and refunds.',
 ads:'<b>Ads</b> — every ad dollar in one place: Amazon Sponsored Products, Brands, Display, and Meta. Higher return (×) is better; TACoS = all ad spend ÷ all sales.',
 stock:'<b>Stock</b> — will we run out, or sit on too much? From Amazon’s FBA inventory reports.',
 cust:'<b>Customers</b> — are people happy and coming back? Returns, refunds and repeat buyers from Amazon and Shopify.',
 ops:'<b>Operations</b> — what needs doing today: Shopify orders to ship and Amazon account health.'};
const PEND=[
 ['amazon','Traffic and conversion',['Sessions (visits)','Conversion rate','Page views','Buy Box %'],'Amazon Sales & Traffic report','free'],
 ['amazon','Best Seller Rank · top 10 products',['Rank today','Change vs last week','Category'],'Amazon Catalog API','free'],
 ['amazon cust','Amazon returns and refunds',['Return rate %','Refunds $','Top return reasons','Most returned products'],'Amazon returns report + Finances API','free'],
 ['amazon ops','Account health',['Order defect rate','Late shipment rate','Cancellation rate','Policy warnings'],'Amazon seller performance report','free'],
 ['amazon shop','Profit after costs',['Product cost','Amazon / Shopify fees','Shipping','Profit $'],'Amazon Finances API + product cost per SKU from the ERP','free'],
 ['cust','Reviews and ratings',['Star rating per product','New reviews','New 1–2★ reviews'],'Needs a paid review tool (no official Amazon API)','₹2–8k / month'],
 ['stock','Days of stock and reorder list',['Days of stock left per SKU','SKUs under 14 days','How much to order'],'Amazon FBA inventory report','free'],
 ['stock','Stranded and unfulfillable',['Stranded units','Unfulfillable units','Value stuck'],'Amazon FBA inventory report','free'],
 ['stock','Aged stock and storage fees',['Stock 180+ days old','Storage fees coming','Products to clear'],'Amazon inventory age report','free'],
 ['stock','Inbound shipments',['Shipments on the way','Units','Expected arrival'],'Amazon FBA inbound API','free'],
 ['shop cust','Shopify visits and conversion',['Sessions','Conversion rate','Abandoned checkouts','Checkout value lost'],'Shopify analytics','free'],
 ['cust','New vs returning customers',['New customers','Returning customers','Repeat purchase rate'],'Shopify customers','free'],
 ['cust','Customer cost and lifetime value',['Cost to win a customer (CAC)','Lifetime value (LTV)','LTV : CAC'],'Shopify customers + Meta spend','free'],
 ['cust shop','Shopify refunds by product',['Refund rate %','Most refunded products','Refund reasons'],'Shopify refunds','free'],
 ['ops','Orders to ship',['Waiting to ship','Late orders','Shipped today'],'Shopify fulfilment + ERP orders','free'],
 ['ops','Customer service',['Open cases','Oldest case','Answered today'],'Amazon messages / Shopify inbox','free']];
const introCards=()=>Object.entries(INTRO).map(([t,x])=>`<div class="tabintro" data-tab="${t}">${x}</div>`).join('');
// every MIS card starts hidden ("nodata") and appears only when drawMis has real figures for it — no "Coming" cards
function comingCards(){return PEND.map(([tabs,t,items,src,cost],i)=>`<div class="card c4 pend nodata" id="pend${i}" data-tab="${tabs}"><div class="hd"><div><h2>${t}</h2></div><span class="soon">Coming</span></div>${items.map(i=>`<div class="row2"><span>${i}</span><span class="sk"></span></div>`).join('')}<div class="src">Fills from: <b>${src}</b> · ${cost}</div></div>`).join('')}
const endOf=(d,mo)=>new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7)-1+mo,0)).toISOString().slice(0,10);
const spark=(v,col)=>{const mx=Math.max(...v),mn=Math.min(...v),r=mx-mn||1;return`<svg class="sp" viewBox="0 0 96 34" preserveAspectRatio="none"><polyline fill="none" stroke="${col}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${v.map((x,i)=>(i*96/(v.length-1)).toFixed(1)+','+(31-(x-mn)/r*28).toFixed(1)).join(' ')}"/></svg>`};
const IC={cart:'<path d="M3 4h2l2.4 11h10.2L20 7H6.2"/><circle cx="9" cy="19" r="1.4"/><circle cx="17" cy="19" r="1.4"/>',box:'<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7"/><path d="M12 11v10"/>',tag:'<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.4"/>',cal:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
 mega:'<path d="M3 11l15-6v14L3 13z"/><path d="M7 13v5a2 2 0 004 0v-4"/>',pct:'<path d="M19 5L5 19"/><circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="17" r="2.5"/>',leaf:'<path d="M5 19C5 10 11 4 20 4c0 9-6 15-15 15z"/><path d="M5 19l8-8"/>',bag:'<path d="M6 7h12l-1 13H7z"/><path d="M9 7a3 3 0 016 0"/>'};
const icon=k=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${IC[k]}</svg>`;

function draw(){
 const T=PD.day,Y=sh(T,-1),mon=T.slice(0,8)+'01',qm=Math.floor((+T.slice(5,7)-1)/3)*3+1,qtr=T.slice(0,5)+String(qm).padStart(2,'0')+'-01',FY=fyOf(T),yr=FY.a,L30=days(sh(Y,-29),Y);
 const R=rangeOf(T),PA=R.a,PE=R.e,PL=R.label;
 document.querySelectorAll('.pname').forEach(e=>e.textContent=R.label);
 const y=sum(PA,PE),yl=lySum(PA,PE),a=ads(PA,PE),spend=a.sp+a.meta,mtd=sum(mon,T).s,mtdLy=sumLY(mon,T).s,am=sum(PA,PE,BRS(),['amazon']).s;
 const s30=L30.map(d=>sum(d,d)),a30=L30.map(d=>ads(d,d));
 const sb=BRS().reduce((t,b)=>{const x=((HI.bd||{})[b]||{})[Y];if(x){t.t+=+x[6];t.g+=+x[0];t.d+=Math.abs(+x[1]||0)}return t},{t:0,g:0,d:0});
 // ---- 8 big pastel tiles ----
 const TL=[
  ['t-blue','cart','Sales yesterday',m(y.s),chg(gr(y.s,yl.s)),'last year '+m(yl.s),s30.map(v=>v.s),'#4867b5'],
  ['t-purple','box','Orders yesterday',nn(y.o),chg(gr(y.o,yl.o)),nn(y.u)+' units',s30.map(v=>v.o),'#9a83d4'],
  ['t-yellow','cal','Sales this month',m(mtd),chg(gr(mtd,mtdLy)),'last year '+m(mtdLy),s30.map(v=>v.s),'#d0923a'],
  ['t-pink','pct','TACoS yesterday',pc(y.s?spend/y.s:NaN),'','ads '+m(spend)+' ÷ sales',s30.map((v,i)=>v.s?(a30[i].sp+a30[i].meta)/v.s:0),'#cf5a4e'],
  ['t-green','tag','Average order',y.o?'$'+(y.s/y.o).toFixed(2):'—',chg(gr(y.s/y.o,yl.s/yl.o)),'last year $'+(yl.o?(yl.s/yl.o).toFixed(2):'—'),s30.map(v=>v.o?v.s/v.o:0),'#3f9a6b'],
  ['t-teal','mega','Ad spend yesterday',m(spend),'','Amazon '+m(a.sp)+' · Meta '+m(a.meta),a30.map(v=>v.sp+v.meta),'#4c9f94'],
  ['t-orange','leaf','Organic share · Amazon',pc(am?(am-a.s)/am:NaN),'','not from ads · ad sales '+m(a.s),L30.map((d,i)=>{const s=sum(d,d,BRS(),['amazon']).s;return s?(s-a30[i].s)/s:0}),'#d98b5f'],
  ['t-slate','bag','Shopify total sales',m(sb.t),'',sb.g?'discounts '+pc(sb.d/sb.g)+' of gross':'yesterday',L30.map(d=>BRS().reduce((t,b)=>{const x=((HI.bd||{})[b]||{})[d];return t+(x?+x[6]:0)},0)),'#5b6573']];
 // only 4 headline cards (Power BI style): the rest of these numbers live in the cards below or the tabs
 // 4 headline cards for the chosen period: the number, its change vs the same days last year, and how far it is to the goal
 const gS=yl.s*2;   // the page brand's goal, used by the takeaways below
 // the 4 headline cards have their own brand dropdown too (Total / Ridhi / CPC)
 as('kpi',()=>{ const y=sum(PA,PE),yl=lySum(PA,PE),a=ads(PA,PE),spend=a.sp+a.meta,s30=L30.map(d=>sum(d,d)),a30=L30.map(d=>ads(d,d));
 const gS=yl.s*2,gO=yl.o*2,tac=y.s?spend/y.s:NaN,tacL=R.label.replace(/^./,c=>c.toUpperCase());
 const K=[[['','cart','Sales · '+R.label,m(y.s),chg(gr(y.s,yl.s)),gS?`goal ${m(gS)} · <b style="color:${y.s>=gS?'#3a8a61':'#a8701f'}">${pc(y.s/gS)}</b>`:'no last-year sales, so no goal yet',s30.map(v=>v.s)],'#4867b5'],
  [['','box','Orders · '+R.label,nn(y.o),chg(gr(y.o,yl.o)),`${nn(y.u)} units · last year ${nn(yl.o)}`,s30.map(v=>v.o)],'#3f9a6b'],
  [['','tag','Average order · '+R.label,y.o?'$'+(y.s/y.o).toFixed(2):'—',chg(gr(y.s/y.o,yl.s/yl.o)),`last year $${yl.o?(yl.s/yl.o).toFixed(2):'—'}`,s30.map(v=>v.o?v.s/v.o:0)],'#9a83d4'],
  // Shopify only: Meta's ROAS (what Meta ads brought back per $1) instead of TACoS — the number a Shopify owner runs on
  CH=='shopify'?[['','pct','ROAS · '+R.label,a.meta?(a.mv/a.meta).toFixed(2)+'×':'—','',a.meta?`Meta sales ${m(a.mv)} ÷ Meta spend ${m(a.meta)}${PER=='day'?' · so far today':''}`:'no Meta spend for these days',
   s30.map((v,i)=>a30[i].meta?a30[i].mv/a30[i].meta:0)],'#d0923a']:
  [['','pct','TACoS · '+R.label,PER=='day'?'—':pc(tac),'',PER=='day'?`too early to judge · ads so far ${m(spend)} · see Yesterday`:a.sp+a.meta?`ads ${m(spend)} · Amazon ${m(a.sp)} · Meta ${m(a.meta)}`:'no ad figures for these days yet',s30.map((v,i)=>v.s?(a30[i].sp+a30[i].meta)/v.s:0)],'#d0923a']];
 $('tiles').innerHTML=K.map(([t,col],i)=>`<div class="kc c3" style="animation-delay:${i*60}ms"><div class="ri" style="background:${col}">${icon(t[1])}</div><div style="min-width:0"><div class="lb">${t[2]}</div><div class="v">${t[3]}</div><div class="s">${t[4]?t[4]+' <span style="color:var(--mut)">vs last year</span>':''}</div><div class="s" style="color:var(--mut)">${t[5]}</div></div>${spark(t[6],col)}</div>`).join('');});
 // ---- hello + summary ----
 const h=hourPT();$('hello').textContent=(h<12?'Good morning':h<17?'Good afternoon':'Good evening')+' — here is Ridhi Home';
 const lt=lyToday(),tNow=sum(T,T).s,mg=sumLY(mon,T).s*2,mpace=mg?mtd/mg:NaN;
 if($('say'))$('say').innerHTML=`<b>Yesterday</b> ${m(y.s)}, ${isFinite(gr(y.s,yl.s))?(gr(y.s,yl.s)>=0?'up ':'down ')+Math.abs(Math.round(gr(y.s,yl.s)*100))+'%':'new'} on last year · <b>November</b> ${m(mtd)}, <b class="${mpace>=1?'up':'dn'}">${pc(mpace)}</b> of goal pace · <b>Today</b> ${m(tNow)} so far (${pc(lt.s?tNow/(lt.s*2):NaN)} of the goal for this hour) · <b>TACoS</b> ${pc(y.s?spend/y.s:NaN)} yesterday`;
 // ---- pie ----
 { const P=[['Ridhi Amazon',['SP'],['amazon'],'#4867b5'],['Ridhi Shopify',['SP'],['shopify'],'#93a9dc'],['CPC Amazon',['CPC'],['amazon'],'#e9c98d'],['CPC Shopify',['CPC'],['shopify'],'#e9998b']].filter(p=>BRS().includes(p[1][0])&&CHS().includes(p[2][0])).map(p=>[p[0],sum(PA,PE,p[1],p[2]).s,p[3]]),t=P.reduce((s,p)=>s+p[1],0)||1;
  let o=0,s='';P.forEach(p=>{const L=p[1]/t*100;s+=`<circle cx=21 cy=21 r=15.9 fill=none stroke="${p[2]}" stroke-width=7 stroke-dasharray="${Math.max(0,L-.6)} ${100.6-L}" stroke-dashoffset="${25-o}"><title>${p[0]} ${m(p[1])}</title></circle>`;o+=L});
  $('pie').innerHTML=s+`<text x=21 y=21 text-anchor=middle font-size=5.6 font-weight=800 fill="#1c2434">${m(t)}</text><text x=21 y=25.5 text-anchor=middle font-size=2.8 fill="#64748b">total ${R.label}</text>`;
  $('pieL').innerHTML=P.map(p=>`<div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:12.5px"><span style="width:9px;height:9px;border-radius:50%;background:${p[2]}"></span><span style="flex:1">${p[0]}</span><b>${m(p[1])}</b><span class="s" style="width:36px;text-align:right">${pc(p[1]/t)}</span></div>`).join('')}
 // ---- grouped bars by month (13) ----
 // the months of this financial year (April → now), each against the same month last year
 as('months',()=>{ const M=[];for(let d=FY.a;d<=T;d=sh(endOf(d,1),1)){const now=d.slice(0,7)==T.slice(0,7),e=now?T:endOf(d,1);M.push([new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short'})+(d.slice(5,7)<'04'?' ’'+d.slice(2,4):''),sum(d,e).s,sum(sh(d,-364),sh(e,-364)).s,now])}
  // One bar per month: this year solid, LAST YEAR as a wide pale bar behind it — so the gap is what you see — and the growth
  // written on top in words a founder reads at a glance. The month still running shows sold-so-far + a dotted "heading for".
  const cur=M[M.length-1],dIn=+T.slice(8),dAll=+endOf(mon,1).slice(8),proj=cur[1]/Math.max(1,dIn-(hourPT()<12?1:0)+.0001)*dAll;
  // One ROW per month, newest at the top: month · bar (this year) with a dark tick where last year was · amount · growth pill.
  // A month whose last year was tiny (under 10% of this year: Shopify's first weeks) says "new", not "+4603%".
  const mx=Math.max(...M.map(r=>Math.max(r[1],r[2])),proj)||1;
  $('mb').innerHTML=M.slice().reverse().map((r,i)=>{const last=i==0,g=gr(r[1],r[2]),tiny=noLY(r[2],r[1]);
   const pillH=tiny?'<span class="mp n">new</span>':`<span class="mp ${g>=0?'ok':'bad'}">${g>=0?'▲':'▼'} ${Math.abs(Math.round(g*100))}%</span>`;
   return`<div class="mr ${last?'cur':''}" style="--i:${i}" title="${r[0]}: ${m(r[1])}${last?' so far, heading for '+m(proj):''} · last year ${m(r[2])}">
    <span class="mn">${r[0]}${last?'<small>so far</small>':''}</span>
    <span class="mt">${last&&proj>r[1]?`<i class="hf" style="width:${proj/mx*100}%"></i>`:''}<i class="ty" data-w="${r[1]/mx*100}"></i>${r[2]?`<b class="lyk" style="left:${r[2]/mx*100}%"></b>`:''}</span>
    <span class="mv">${m(r[1])}${last&&proj>r[1]?`<small>→ ${m(proj)}</small>`:''}</span>${pillH}</div>`}).join('');
  requestAnimationFrame(()=>requestAnimationFrame(()=>$('mb').querySelectorAll('.mt .ty').forEach(x=>x.style.width=x.dataset.w+'%')));
  // "months with a real comparison" is now the exact inverse of the tiny test above, so the count under the
  // chart can never include a month whose rows said "new". A month that sold nothing in EITHER year used to
  // slip in here (0 >= 0) and count towards "beat last year"; it no longer does.
  const done=M.slice(0,-1),full=done.filter(r=>!noLY(r[2],r[1])),beat=full.filter(r=>r[1]>=r[2]).length,best=done.length?done.reduce((a,r)=>r[1]>a[1]?r:a):null,tF=M.reduce((a,r)=>a+r[1],0),lF=M.reduce((a,r)=>a+r[2],0),gF=gr(tF,lF);
  const who=BR=='all'?'':(BR=='SP'?'Ridhi':'CPC')+' · ';
  $('mbS').innerHTML=`${who}<b>FY ${FY.name}</b> so far ${m(tF)} <b class="${tF>=lF?'up':'dn'}">${isFinite(gF)?(gF>=0?'+':'')+Math.round(gF*100)+'%':''}</b>`+(full.length?` · <b class="${beat==full.length?'up':''}">${beat} of ${full.length}</b> months beat last year`:'')+(best?` · best <b>${best[0]} ${m(best[1])}</b>`:'')+` · ${cur[0]} heading for <b>${m(proj)}</b>`})
 // ---- goals: progress bars ----
 // brand from the card's own dropdown (Total / Ridhi / CPC); year = financial year, April – March
 as('goals',()=>{ const lt=lyToday(),tNow=sum(T,T).s;
  const G=[['Today',T,T,lt.s,lt.w,lt.h/24],['This week',sh(T,-((new Date(T+'T12:00:00Z').getUTCDay()+6)%7)),sh(T,6-((new Date(T+'T12:00:00Z').getUTCDay()+6)%7))],['This month',mon,endOf(mon,1)],['This quarter · Q'+fyQ(qm),qtr,endOf(qtr,3)],['FY '+FY.name,FY.a,FY.e]].map(g=>{if(g[0]=='Today')return[g[0],tNow,g[3]*2,g[4]*2,g[5],g[3]];const act=sum(g[1],T).s,now=lySum(g[1],T).s,all=sumLY(g[1],g[2]).s;return[g[0],act,now*2,all*2,all?now/all:0,now]});
  $('goals').innerHTML=G.map(([n,act,gNow,gAll,should,lyNow])=>{
   // no sales on these days last year (Shopify before Jan 2026) → no goal to measure against: say so calmly, no red
   const noGoal=noLY(lyNow,act),early=n=='Today'&&hourPT()<8,p=gNow?act/gNow:NaN,c=noGoal||early?'#94a3b8':p>=1?'#3f9a6b':p>=.85?'#d0923a':'#cf5a4e',sc=Math.max(gAll,act)*1.05||1;
   return`<div class="pb"><div class="t"><span><b>${n}</b> <span class="s">· ${m(act)}${noGoal?'':' of '+m(gAll)}</span></span><b style="color:${c}">${early?'early in the day':noGoal?'no goal yet · new last year':pc(p)+' of pace'}</b></div><div class="trk"><i class="ly" style="width:${Math.min(100,lyNow/sc*100)}%"></i><i style="width:${Math.min(100,act/sc*100)}%;background:${c};opacity:.9"></i>${noGoal?'':`<b style="left:${Math.min(100,gAll*should/sc*100)}%"></b>`}</div></div>`}).join('')})
 // ---- ads by type ----
 as('ads',()=>{ const a7=ads(PA,PE),R=[['Sponsored Products',a7.type.sp,'#4867b5'],['Sponsored Brands',a7.type.sb,'#93a9dc'],['Sponsored Display',a7.type.sd,'#c9d4ee']].filter(r=>r[1][2]>0).map(r=>[r[0],r[1][2],r[1][4],r[2]]);if(a7.meta)R.push(['Meta',a7.meta,a7.mv,'#9a83d4']);
  if(!a7.type.sp[2]&&!a7.type.sb[2]&&a7.sp){R.unshift(['Amazon ads (all types)',a7.sp,a7.s,'#4867b5'])}
  const mx=Math.max(...R.map(r=>r[2]/r[1]),1),s7=sum(PA,PE).s,ts=R.reduce((a,r)=>a+r[1],0),tv=R.reduce((a,r)=>a+r[2],0);
  // Today: Amazon books an ad's sale a day or more after the click, so today's return always looks near zero — don't show it
  if(PER=='day'){
   // Today: what has been spent so far (that is real), and yesterday's whole-day result to judge by — not a fake 0.0×
   const yd=ads(Y,Y),ys=sum(Y,Y).s,ysp=yd.sp+yd.meta,amzT=a7.sp,metaT=a7.meta,tt=amzT+metaT||1;
   const row=(n,v,c)=>`<div class="pb"><div class="t"><span><b>${n}</b></span><b>${m(v)}</b></div><div class="trk"><i style="width:${v/tt*100}%;background:${c}"></i></div></div>`;
   $('adsB').innerHTML=`<div class="t" style="margin:2px 0 6px"><span class="s">Spent so far today</span><b style="font-size:22px">${m(ts)}</b></div>`+
    (amzT?row('Amazon ads',amzT,'#4867b5'):'')+(metaT?row('Meta',metaT,'#9a83d4'):'')+
    `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px">
      <div style="background:#f6f7fb;border-radius:12px;padding:10px 12px"><div class="s">Yesterday spent</div><div style="font-size:18px;font-weight:800">${m(ysp)}</div></div>
      <div style="background:#f6f7fb;border-radius:12px;padding:10px 12px"><div class="s">Yesterday back per $1</div><div style="font-size:18px;font-weight:800;color:${ysp&&(yd.s+yd.mv)/ysp>=2.5?'#3f9a6b':'#d0923a'}">${ysp?((yd.s+yd.mv)/ysp).toFixed(2)+'×':'—'}</div></div>
      <div style="background:#f6f7fb;border-radius:12px;padding:10px 12px"><div class="s">Yesterday TACoS</div><div style="font-size:18px;font-weight:800;color:${ys&&ysp/ys>.15?'#cf5a4e':'#3f9a6b'}">${ys?pc(ysp/ys):'—'}</div></div></div>
    <div class="s" style="margin-top:10px">Today’s return shows tomorrow: Amazon counts an ad’s sale when the order comes in.</div>`;$('ads').innerHTML='';}else
  if(!R.length){$('adsB').innerHTML=`<div class="s" style="padding:20px 0">No ad figures for ${PL} yet — Amazon reports ads a day late.</div>`;$('ads').innerHTML='';}else
  $('adsB').innerHTML=R.map(r=>{const ro=r[2]/r[1];return`<div class="pb"><div class="t"><span><b>${r[0]}</b> <span class="s">· spend ${m(r[1])} · sales ${m(r[2])}</span></span><b class="${ro>=3?'up':ro>=2?'':'dn'}">${ro.toFixed(1)}×</b></div><div class="trk"><i style="width:${ro/mx*100}%;background:${r[3]}"></i></div></div>`}).join('');
  if(R.length&&PER!='day')$('ads').innerHTML=`<tr><th>${PL}</th><th>Spend</th><th>Ad sales</th><th>ROAS</th><th>TACoS</th></tr><tr><td><b>Total</b></td><td><b>${m(ts)}</b></td><td><b>${m(tv)}</b></td><td><b>${ts?(tv/ts).toFixed(1)+'×':'—'}</b></td><td><b>${pc(s7?ts/s7:NaN)}</b></td></tr>`})
 // ---- daily line ----
 as('daily',()=>{ const CW=R.chart,P=CW.map(d=>[d,sum(d,d).s,d===T?lyToday().s:sumLY(d,d).s]),BX=chartBox('dl',150),W=BX.W,H=BX.H,mx=Math.max(...P.map(p=>Math.max(p[1],p[2]*2)))*1.08||1,x=i=>34+i*(W-34)/(P.length-1),yy=v=>H-v/mx*H+8,cv=k=>P.map((p,i)=>(i?'L':'M')+x(i).toFixed(1)+','+yy(k(p)).toFixed(1)).join(' ');
  let s=[0,.5,1].map(f=>`<line x1=34 x2=${W} y1=${yy(mx*f)} y2=${yy(mx*f)} stroke="#eef1f5"/><text x=0 y=${yy(mx*f)+3} font-size=10 fill="#9aa4b5">${m(mx*f)}</text>`).join('');
  s+=`<path d="${cv(p=>p[1])} L${W},${H+8} L34,${H+8} Z" fill="rgba(72,103,181,.08)"/><path d="${cv(p=>p[2]*2)}" fill=none stroke="#d0923a" stroke-width=1.5 stroke-dasharray="5 4"/><path d="${cv(p=>p[2])}" fill=none stroke="#e6dcc8" stroke-width=2 /><path d="${cv(p=>p[1])}" fill=none stroke="#4867b5" stroke-width=2.8 stroke-linejoin=round />`;
  { const i0=P.findIndex(p=>p[0]>=PA),i1=P.length-1-[...P].reverse().findIndex(p=>p[0]<=PE);if(i0>=0&&i1>=i0){const hw=(W-34)/Math.max(1,P.length-1)/2;s=`<rect x=${x(i0)-hw} y=0 width=${x(i1)-x(i0)+2*hw} height=${H+8} fill="#eef2ff" rx=6 /><text x=${x(i0)-hw+6} y=14 font-size=11 font-weight=700 fill="#4867b5">${PL}</text>`+s}}
  const stp=Math.max(1,Math.ceil(P.length/7));P.forEach((p,i)=>{if(i%stp==0&&P.length-1-i>stp/2||i==P.length-1)s+=`<text x=${x(i)} y=${H+24} text-anchor=middle font-size=10.5 fill="#64748b">${new Date(p[0]+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric'})}</text>`});
  s+=`<line id="hl" y1=0 y2=${H+8} stroke="#1c2434" stroke-dasharray="3 3" style="display:none"/><circle id="hcc" r=4.5 fill="#4867b5" stroke="#fff" stroke-width=2 style="display:none"/>`;
  // drawn at the card's real width, never stretched: text stays sharp
  const sv=$('dl');sv.setAttribute('viewBox',`0 0 ${W} ${H+30}`);sv.removeAttribute('preserveAspectRatio');sv.style.height=(H+30)+'px';sv.innerHTML=s;
  const hit=P.filter(p=>p[1]>=p[2]*2).length,t=P.reduce((a,p)=>a+p[1],0),l=P.reduce((a,p)=>a+p[2],0);
  { const best=P.reduce((a,p)=>p[1]>a[1]?p:a),wk=[0,0,0,0,0,0,0],wn=[0,0,0,0,0,0,0];P.forEach(p=>{const d=new Date(p[0]+'T12:00:00Z').getUTCDay();wk[d]+=p[1];wn[d]++});const avg=wk.map((v,i)=>wn[i]?v/wn[i]:0),bd=avg.indexOf(Math.max(...avg));
   $('dIns').innerHTML=`<b>Best day</b> ${new Date(best[0]+'T12:00:00Z').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})} at ${m(best[1])}. <b>${['Sundays','Mondays','Tuesdays','Wednesdays','Thursdays','Fridays','Saturdays'][bd]}</b> sell the most on average (${m(avg[bd])}).`}$('dS').innerHTML=`${R.chartLabel} · ${m(t)} · <b class="${t>=l?'up':'dn'}">${isFinite(gr(t,l))?(gr(t,l)>=0?'+':'')+Math.round(gr(t,l)*100)+'%':''}</b> vs last year · goal hit on ${hit} of ${P.length} days`;
  sv.onmousemove=e=>{const r=sv.getBoundingClientRect(),fx=(e.clientX-r.left)/r.width*W,i=Math.max(0,Math.min(P.length-1,Math.round((fx-34)/(W-34)*(P.length-1)))),p=P[i],X=x(i);
   $('hl').setAttribute('x1',X);$('hl').setAttribute('x2',X);$('hl').style.display='';$('hcc').setAttribute('cx',X);$('hcc').setAttribute('cy',yy(p[1]));$('hcc').style.display='';
   const tp=$('tip2');tp.style.display='block';tp.style.left=(X/W*r.width)+'px';tp.style.top=(yy(p[1])/(H+30)*r.height)+'px';tp.innerHTML=`<b>${new Date(p[0]+'T12:00:00Z').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})}</b> · ${m(p[1])}<br><span style="opacity:.75">last year ${m(p[2])} · goal ${m(p[2]*2)}</span>`};
  sv.onmouseleave=()=>{$('tip2').style.display='none';$('hl').style.display='none';$('hcc').style.display='none'}})
 // ---- heatmap ----
 { const end=Y,start=sh(end,-90),st0=sh(start,-((new Date(start+'T12:00:00Z').getUTCDay()+6)%7)),wk=[];for(let d=st0;d<=end;d=sh(d,7))wk.push(d);let hit=0,n=0,h='';
  ['Mon','','Wed','','Fri','','Sun'].forEach((w,r)=>{h+=`<div class="wd">${w}</div>`;wk.slice(-13).forEach(ws=>{const d=sh(ws,r);if(d>end||d<start){h+='<div style="background:#f6f7f9"></div>';return}
   const v=sum(d,d).s,g=sumLY(d,d).s*2,p=g?v/g:1;if(!g){h+=`<div style="background:#eef1f6" title="${d} · ${m(v)} · no last-year sales to compare"></div>`;return}n++;if(p>=1)hit++;const c=p<.8?'#f6c9c4':p<.95?'#fbe1bd':p<1.15?'#dcefe4':'#5fae88';h+=`<div style="background:${c}" title="${d} · ${m(v)} · goal ${m(g)} · ${pc(p)}"></div>`})});
  $('heat').innerHTML=h;$('heatS').innerHTML=n?`last 13 weeks · goal hit on <b style="color:#1c2434">${hit} of ${n}</b> days (${pc(hit/n)})`:'last 13 weeks · no last-year sales to set a goal (grey)'}
 // ---- funnel as stepped bars ----
 { const a7=ads(sh(Y,-6),Y),st=[['Impressions',a7.i,'people saw an ad','#4867b5'],['Clicks',a7.c,'CTR '+(a7.i?(a7.c/a7.i*100).toFixed(2)+'%':'—'),'#5f7cc4'],['Ad orders',a7.o,'conversion '+(a7.c?(a7.o/a7.c*100).toFixed(1)+'%':'—'),'#93a9dc'],['Ad sales',a7.s,'ROAS '+(a7.sp?(a7.s/a7.sp).toFixed(1)+'×':'—')+' on '+m(a7.sp),'#e9c98d']];
  const lg=v=>Math.log10(Math.max(1,v)),mx=lg(a7.i)||1;
  $('fn').innerHTML=CH=='shopify'?'<div class="s">Shopify has no Amazon ads — pick All or Amazon.</div>':st.map((s,i)=>`<div style="display:grid;grid-template-columns:110px 1fr 130px;gap:10px;align-items:center"><div><b>${s[0]}</b></div><div class="trk" style="height:22px;border-radius:7px"><i style="width:${Math.max(6,(i==3?lg(a7.s):lg(s[1]))/mx*100)}%;background:${s[3]};border-radius:7px"></i></div><div style="text-align:right"><b style="font-size:15px">${i==3?m(s[1]):nn(s[1])}</b><div class="s">${s[2]}</div></div></div>`).join('')}
 // ---- today by hour ----
 { const cum=k=>{const a=Array(24).fill(0);BRS().forEach(b=>CHS().forEach(c=>((((PD.hours||{})[b]||{})[c]||{})[k]||[]).forEach(x=>a[+x[0]]+= +x[3]||0)));let r=0;return a.map(v=>r+=v)},now=cum('now'),l=cum('ly'),lw=cum('lw'),hh=lt.h,BX=chartBox('hr',150),W=BX.W,H=BX.H,mx=Math.max(...l.map(v=>v*2),...lw,...now)*1.05||1,x=i=>34+i*(W-34)/23,yy=v=>H-v/mx*H+8,P=a=>a.map((v,i)=>x(i)+','+yy(v)).join(' ');
  let s=[0,.5,1].map(f=>`<line x1=34 x2=${W} y1=${yy(mx*f)} y2=${yy(mx*f)} stroke="#eef1f5"/><text x=0 y=${yy(mx*f)+3} font-size=10 fill="#9aa4b5">${m(mx*f)}</text>`).join('');
  s+=`<polyline fill=none stroke="#d0923a" stroke-width=1.4 stroke-dasharray="5 4" points="${P(l.map(v=>v*2))}"/><polyline fill=none stroke="#e6dcc8" stroke-width=2 points="${P(l)}"/><polyline fill=none stroke="#8ccbb0" stroke-width=2 points="${P(lw)}"/>`;
  s+=`<polygon points="${x(0)},${H+8} ${P(now.slice(0,hh+1))} ${x(hh)},${H+8}" fill="rgba(72,103,181,.10)"/><polyline fill=none stroke="#4867b5" stroke-width=2.8 points="${P(now.slice(0,hh+1))}"/><circle cx=${x(hh)} cy=${yy(now[hh])} r=4.5 fill="#4867b5" stroke="#fff" stroke-width=2 />`;
  [0,6,12,18,23].forEach((i,k)=>s+=`<text x=${x(i)} y=${H+24} text-anchor=${k==0?'start':k==4?'end':'middle'} font-size=11 fill="#64748b">${['12am','6am','12pm','6pm','11pm'][k]}</text>`);
  const sv=$('hr');sv.setAttribute('viewBox',`0 0 ${W} ${H+30}`);sv.removeAttribute('preserveAspectRatio');sv.style.height=(H+30)+'px';sv.innerHTML=s;
  $('tdS').innerHTML=`<b style="color:#1c2434">${m(now[hh])}</b> so far · last year same hour ${m(l[hh])} · day goal ${m(l[23]*2)}`}
 // ---- shopify ----
 { // Shopify's own breakdown is per whole day, so it runs to yesterday (today's arrives with tonight's read)
  const sE=PE<T?PE:Y,sA=PA<=sE?PA:sE,t=BRS().reduce((t,b)=>{days(sA,sE).forEach(d=>{const x=((HI.bd||{})[b]||{})[d];if(x){t.g+=+x[0];t.d+=Math.abs(+x[1]||0);t.r+=Math.abs(+x[2]||0);t.n+=+x[3];t.st+=(+x[4])+(+x[5]);t.t+=+x[6];t.o+=+x[7]}});return t},{g:0,d:0,r:0,n:0,st:0,t:0,o:0});
  const box=(k,v,sub,col)=>`<div style="background:#f6f7fb;border-radius:12px;padding:10px 12px"><div class="s">${k}</div><div style="font-size:19px;font-weight:800;${col?'color:'+col:''}">${v}</div>${sub?`<div class="s">${sub}</div>`:''}</div>`;
  $('shop').innerHTML=`<div class="s" style="margin:-4px 0 8px">${sA==sE?dn(sA):dn(sA)+' – '+dn(sE)}${PA>Y?' · today’s breakdown arrives tonight, showing yesterday':''}</div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px">${box('Orders',nn(t.o),t.o?'avg $'+(t.t/t.o).toFixed(2):'')+box('Gross sales',m(t.g))+box('Discounts','−'+m(t.d),t.g?pc(t.d/t.g)+' of gross':'','#cf5a4e')+box('Returns','−'+m(t.r),t.g?pc(t.r/t.g)+' of gross':'','#cf5a4e')+box('Net sales',m(t.n))+box('Shipping + taxes',m(t.st))+`<div style="grid-column:span 2;background:#eef2ff;border-radius:12px;padding:10px 12px"><div class="s">Total sales</div><div style="font-size:24px;font-weight:800;color:#4867b5">${m(t.t)}</div></div>`}</div>`;
  // Meta: spend, purchases it reported, return, cost per purchase, and blended return (all Shopify sales ÷ Meta spend)
  const mt=ads(PA,PE),shopAll=sum(PA,PE,BRS(),['shopify']).s,cpp=mt.mp?mt.meta/mt.mp:NaN;
  $('meta').innerHTML=mt.meta?`<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${box('Meta spend',m(mt.meta),nn(mt.mc||0)+' clicks')+box('Sales Meta reports',m(mt.mv),nn(mt.mp||0)+' purchases')+box('Meta return',(mt.mv/mt.meta).toFixed(1)+'×','sales ÷ spend',mt.mv/mt.meta>=2?'#3f9a6b':'#cf5a4e')+box('Cost per purchase',isFinite(cpp)?'$'+cpp.toFixed(2):'—','Meta spend ÷ purchases')+box('Click rate',mt.mi?(mt.mc/mt.mi*100).toFixed(2)+'%':'—',nn(mt.mi||0)+' views')+`<div style="background:#eef2ff;border-radius:12px;padding:10px 12px"><div class="s">Blended return (MER)</div><div style="font-size:19px;font-weight:800;color:#4867b5">${(shopAll/mt.meta).toFixed(1)}×</div><div class="s">all Shopify sales ÷ Meta spend</div></div>`}</div>`:`<div class="s" style="padding:20px 0">No Meta figures for ${PL} yet.</div>`}
 // ---- key takeaways / watch out (written from the numbers above) ----
 { const T7=sum(sh(Y,-6),Y).s,L7=sumLY(sh(Y,-6),Y).s,a7=ads(sh(Y,-6),Y),tac=T7?(a7.sp+a7.meta)/T7:NaN,ro=a7.sp?a7.s/a7.sp:NaN,mr=a7.meta?a7.mv/a7.meta:NaN;
  const R=[['Ridhi Amazon',['SP'],['amazon']],['Ridhi Shopify',['SP'],['shopify']],['CPC Amazon',['CPC'],['amazon']],['CPC Shopify',['CPC'],['shopify']]].map(r=>[r[0],sum(mon,T,r[1],r[2]).s-sumLY(mon,T,r[1],r[2]).s]).sort((p,q)=>q[1]-p[1]);
  const shopShare=sum(mon,T,BRS(),['shopify']).s/(sum(mon,T).s||1),proj=mtd/(+T.slice(8,10))*(+endOf(mon,1).slice(8,10)),mgoal=sumLY(mon,endOf(mon,1)).s*2;
  const take=[`Sales ${PL}: ${m(y.s)}, ${isFinite(gr(y.s,yl.s))?(gr(y.s,yl.s)>=0?'up ':'down ')+Math.abs(Math.round(gr(y.s,yl.s)*100))+'%':'new'} on the same days last year (${pc(gS?y.s/gS:NaN)} of goal).`,`Most of this month’s growth came from <b>${R[0][0]}</b> (+${m(R[0][1])}), then ${R[1][0]} (+${m(R[1][1])}).`,
   `Shopify is now <b>${pc(shopShare)}</b> of sales this month — it did not exist last year.`,`Amazon ads return <b>${isFinite(ro)?ro.toFixed(1)+'×':'—'}</b> on spend; Meta returns <b>${isFinite(mr)?mr.toFixed(1)+'×':'—'}</b>.`];
  const watch=[];if(mgoal&&proj<mgoal)watch.push(`Month heading for ${m(proj)} — ${m(mgoal-proj)} short of the ${m(mgoal)} goal.`);if(tac>.15)watch.push(`TACoS ${pc(tac)} over the last 7 days — above 15%.`);if(isFinite(mr)&&mr<2)watch.push(`Meta returns only ${mr.toFixed(1)}× — check those campaigns.`);
  const cpcT=sum(T,T,['CPC'],['amazon']).s,cpcL=lyToday(['CPC'],['amazon']).s;if(cpcL&&cpcT<cpcL)watch.push(`CPC Amazon is behind last year so far today (${m(cpcT)} vs ${m(cpcL)}).`);if(!watch.length)watch.push('Nothing urgent — all goals on pace.');
  $('take').innerHTML=take.map(x=>`<li>${x}</li>`).join('');$('watch').innerHTML=watch.slice(0,4).map(x=>`<li>${x}</li>`).join('')}
 // ---- freshness ----
 const bad=Object.values(PD.runs||{}).filter(v=>v&&v.ok===false).length;
 $('fresh').innerHTML=`<span class="dot"></span><b>Live</b> · data to ${new Date(PD.asOf).toLocaleString('en-US',{timeZone:'America/Los_Angeles',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})} PT <br>· refreshes every 5 minutes`+(bad?`<br><span class="dn">${bad} feed${bad>1?'s':''} failing</span>`:'');
 if(PER=='events')drawEvents();
 drawStrip();
 drawStand();
 drawMis();
 syncCB();
 applyTab();
}
// Overview = 4 cards + 6 charts + takeaways; the extra charts (funnel, heatmap, Shopify) show only on their own tab.
function applyTab(){const ev=PER=='events';document.querySelectorAll('#mainG [data-tab]').forEach(c=>c.classList.toggle('hide',!c.dataset.tab.split(' ').includes(TAB)));
 $('takeW').classList.toggle('hide',TAB!='all'||ev);$('mainG').classList.toggle('hide',ev);$('tiles').classList.toggle('hide',ev);$('kpiH').classList.toggle('hide',ev);$('evs').classList.toggle('hide',!ev);
 $('perNote').innerHTML=ev?'Amazon’s shopping events this year against last year’s, on <b style="color:#1c2434">'+(BR=='all'?'Ridhi + CPC':BR=='SP'?'Ridhi':'CPC')+'</b>':'Every number below is for <b class="pname" style="color:#1c2434">'+rangeOf(PD.day).label+'</b>, against the same days last year';
 }
$('per').querySelectorAll('button').forEach(b=>b.onclick=()=>{$('per').querySelectorAll('button').forEach(x=>x.classList.toggle('on',x==b));PER=b.dataset.p;try{localStorage.setItem('mis.per',PER)}catch(e){}if(PD){if(PER=='events'){drawEvents();drawStrip();drawStand();applyTab()}else draw()}});
// drawStrip() and drawStand() on the Events branch too: they are what hide the strip and the standing line on
// Events (neither means anything against a list of events). Without the drawStrip() call the Events view kept
// whichever strip was on screen before — last week's days under a list of events.
try{const p=localStorage.getItem('mis.per');if(p){PER=p;$('per').querySelectorAll('button').forEach(x=>x.classList.toggle('on',x.dataset.p==p))}}catch(e){}
$('mainG').insertAdjacentHTML('afterbegin',introCards());   // tab intros first
$('mainG').insertAdjacentHTML('beforeend',comingCards());   // coming cards last
// The Amazon and Shopify tabs show that channel only; going back restores the channel the user picked.
let CH_USER='all';
$('nav').querySelectorAll('button').forEach(b=>b.onclick=()=>{$('nav').querySelectorAll('button').forEach(x=>x.classList.toggle('on',x==b));TAB=b.dataset.t;
 const forced=TAB=='amazon'?'amazon':TAB=='shop'?'shopify':null;CH=forced||CH_USER;$('chn').value=CH;$('chn').disabled=!!forced;if(PD)draw();else applyTab();window.scrollTo({top:0,behavior:'smooth'})});
// page brand switch: every card follows it (and forgets its own pick); a card's dropdown changes only that card
$('bseg').querySelectorAll('button').forEach(b=>b.onclick=()=>{$('bseg').querySelectorAll('button').forEach(x=>x.classList.toggle('on',x==b));BR=b.dataset.b;for(const k in CB)delete CB[k];syncCB();if(PD)draw()});
document.querySelectorAll('select.cb').forEach(s=>s.onchange=()=>{const v=s.value;if(v==BR)delete CB[s.dataset.k];else CB[s.dataset.k]=v;syncCB();if(PD)draw()});$('chn').onchange=e=>{CH=CH_USER=e.target.value;if(PD)draw()};
// The chart's real size: as wide as its card, as tall as the space the card has left (so no empty gap below it)
function chartBox(id,minH){const sv=$(id),p=sv.parentElement;sv.style.height='0px';const r=p.getBoundingClientRect();return{W:Math.max(320,Math.round(r.width)||600),H:Math.max(minH,Math.min(420,Math.round(r.height)-30))}}
// charts are drawn at their real width: redraw when the window changes size (debounced)
{let rt=0,lw=innerWidth;addEventListener('resize',()=>{clearTimeout(rt);rt=setTimeout(()=>{if(PD&&Math.abs(innerWidth-lw)>20){lw=innerWidth;draw()}},250)})}
/* ---------- MIS feeds (sellora.mis_data, filled hourly by selloraMisTick) ----------
 * Each "Coming" card turns into a real one as soon as its feed has data; until then it stays as it is. The publishable key
 * is the same public one live-data.js uses: it can only call the read-only page functions. */
const MIS_URL='https://xkpktnsdmpkwaingvdbd.supabase.co/rest/v1/rpc/mis_data',MIS_KEY='sb_publishable_niq2DDjeCaqJl3_ccv0vtQ_BS8bqQ2Q';
let MIS=null;
async function loadMis(){try{const r=await fetch(MIS_URL,{method:'POST',cache:'no-store',headers:{apikey:MIS_KEY,'Content-Type':'application/json','Content-Profile':'sellora','Accept-Profile':'sellora'},body:JSON.stringify({p_days:120})});const j=await r.json();if(r.ok&&j&&j.ok)MIS=j}catch(e){/* not live yet: the Coming cards stay */}}
// rows of one kind for the brands on view: [{brand, day, data}]
const mk=k=>{const o=[];const K=((MIS||{}).kinds||{})[k]||{};BRS().forEach(b=>Object.entries(K[b]||{}).forEach(([d,v])=>o.push({b,d,v})));return o};
const inRange=(rows,a,e)=>rows.filter(r=>r.d>=a&&r.d<=e);
const box2=(k,v,sub,col)=>`<div style="background:#f6f7fb;border-radius:12px;padding:9px 11px"><div class="s">${k}</div><div style="font-size:18px;font-weight:800;${col?'color:'+col:''}">${v}</div>${sub?`<div class="s">${sub}</div>`:''}</div>`;
const grid2=(...b)=>`<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">${b.join('')}</div>`;
const list=(rows)=>rows.map(r=>`<div class="row2"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${r[0]}</span><b style="white-space:nowrap">${r[1]}</b></div>`).join('');
const fmtPct=v=>v==null?'—':(v*100).toFixed(2)+'%';
// renderers by card title: return the card body, or '' to keep "Coming"
const MISR={
 // REAL DATA ONLY (Umesh, 1 Dec: "dont show false data"): a card shows only when its feed has complete figures for the
 // period; otherwise it returns '' and the card is hidden — never zeros, never part of a period passed off as all of it.
 'Traffic and conversion':(a,e)=>{const t=inRange(mk('traffic'),a,e<PD.day?e:sh(PD.day,-1)).filter(r=>r.v.sessions>0);if(!t.length)return'';const s=t.reduce((x,r)=>({se:x.se+r.v.sessions,pv:x.pv+r.v.pageViews,u:x.u+r.v.units,bb:x.bb+r.v.buyBox*r.v.pageViews}),{se:0,pv:0,u:0,bb:0});
  return grid2(box2('Sessions (visits)',nn(s.se),t.length+' day'+(t.length>1?'s':'')),box2('Conversion',(s.se?s.u/s.se*100:0).toFixed(1)+'%','units ÷ sessions'),box2('Page views',nn(s.pv)),box2('Buy Box',(s.pv?s.bb/s.pv:0).toFixed(1)+'%','',s.pv&&s.bb/s.pv<95?'#cf5a4e':'#3f9a6b'))},
 'Best Seller Rank · top 10 products':()=>{const r=mk('bsr');if(!r.length)return'';const it=r.flatMap(x=>x.v.items||[]).filter(i=>i.rank).sort((p,q)=>p.rank-q.rank).slice(0,10);return list(it.map(i=>[`${i.name||i.asin} <span class="s">${i.category||''}</span>`,'#'+nn(i.rank)]))},
 'Amazon returns and refunds':(a,e)=>{const r=inRange(mk('returns'),a,e),f=inRange(mk('fees'),a,e);if(!r.length&&!f.length)return'';const u=r.reduce((t,x)=>t+x.v.units,0),reasons={};r.forEach(x=>Object.entries(x.v.reasons||{}).forEach(([k,v])=>reasons[k]=(reasons[k]||0)+v));
  const top=Object.entries(reasons).sort((p,q)=>q[1]-p[1])[0],au=sum(a,e,BRS(),['amazon']).u,ref=f.reduce((t,x)=>t+x.v.refunds,0);
  // refunds $ only when Amazon's figures cover every day of the period (and every brand on view); otherwise left out
  const n=days(a,e).length,fullRef=BRS().every(b=>new Set(f.filter(x=>x.b==b).map(x=>x.d)).size>=n);if(!r.length)return'';
  return grid2(box2('Units returned',nn(u),au?pc(u/au)+' of units sold':''),fullRef?box2('Refunds',m(ref),'posted by Amazon','#cf5a4e'):box2('Top reason',top?top[0].replace(/_/g,' ').toLowerCase():'—',top?nn(top[1])+' units':''),fullRef?`<div style="grid-column:span 2">${box2('Top reason',top?top[0].replace(/_/g,' ').toLowerCase():'—',top?nn(top[1])+' units':'')}</div>`:'')},
 'Account health':()=>{const all=mk('health').sort((p,q)=>q.d.localeCompare(p.d)),h=all[0];if(!h)return'';const v=h.v,c=(x,lim)=>x==null?'':x<lim?'#3f9a6b':'#cf5a4e';
  // one brand's health is never shown as both brands': say whose it is
  const whose=BRS().length>1||h.b!=BR?`<div class="s" style="margin-bottom:6px">${h.b=='SP'?'Ridhi':'CPC'} account${BRS().filter(b=>!all.some(x=>x.b==b)).length?' · '+BRS().filter(b=>!all.some(x=>x.b==b)).map(b=>b=='SP'?'Ridhi':'CPC').join(', ')+' not available from Amazon':''}</div>`:'';
  return whose+grid2(box2('Health rating',v.ahrScore??'—',v.ahrStatus||''),box2('Order defect rate',fmtPct(v.orderDefectRate),'must stay under 1%',c(v.orderDefectRate,.01)),box2('Late shipment',fmtPct(v.lateShipmentRate),'under 4%',c(v.lateShipmentRate,.04)),box2('Policy issues',nn(v.policyIssues||0),'cancel rate '+fmtPct(v.cancelRate),v.policyIssues?'#cf5a4e':'#3f9a6b'))},
 'Profit after costs':(a,e)=>{const f=inRange(mk('fees'),a,e),n=days(a,e).length;if(!f.length||!BRS().every(b=>new Set(f.filter(x=>x.b==b).map(x=>x.d)).size>=n))return'';const t=f.reduce((x,r)=>({p:x.p+r.v.principal,fe:x.fe+r.v.fees,re:x.re+r.v.refunds}),{p:0,fe:0,re:0});
  return grid2(box2('Sales posted',m(t.p),'Amazon'),box2('Amazon fees',m(t.fe),t.p?pc(t.fe/t.p)+' of sales':'','#cf5a4e'),box2('Refunds',m(t.re),'','#cf5a4e'),box2('Left after fees',m(t.p-t.fe-t.re),'before product cost'))},
 'Days of stock and reorder list':()=>{const inv=mk('inventory').sort((p,q)=>q.d.localeCompare(p.d)),tr=mk('traffic').filter(r=>(r.v.asins||[]).length);if(!inv.length||!tr.length)return'';const sold={};tr.filter(r=>r.d>=sh(PD.day,-30)).forEach(r=>(r.v.asins||[]).forEach(x=>sold[x.asin]=(sold[x.asin]||0)+x.units));const days=Math.max(1,new Set(tr.filter(r=>r.d>=sh(PD.day,-30)).map(r=>r.d)).size);
  const skus=inv.flatMap(r=>r.v.skus||[]).map(s=>({...s,per:(sold[s.asin]||0)/days})).filter(s=>s.per>0).map(s=>({...s,left:Math.round(s.fulfillable/s.per)})).sort((p,q)=>p.left-q.left);const T=inv.reduce((t,r)=>t+r.v.totals.fulfillable,0);
  return `<div class="s" style="margin-bottom:4px">${nn(T)} units ready to sell · ${skus.filter(s=>s.left<14).length} SKUs under 14 days</div>`+list(skus.slice(0,7).map(s=>[`${s.sku} <span class="s">${s.per.toFixed(1)}/day</span>`,`<span style="color:${s.left<14?'#cf5a4e':s.left<30?'#d0923a':'#3f9a6b'}">${s.left} days</span>`]))},
 'Stranded and unfulfillable':()=>{const s=mk('stranded').sort((p,q)=>q.d.localeCompare(p.d)),inv=mk('inventory').sort((p,q)=>q.d.localeCompare(p.d));if(!s.length&&!inv.length)return'';const st=s.reduce((t,r)=>({u:t.u+r.v.units,v:t.v+r.v.value,k:t.k+r.v.skus}),{u:0,v:0,k:0}),un=inv.reduce((t,r)=>t+r.v.totals.unfulfillable,0);
  return grid2(box2('Stranded units',nn(st.u),nn(st.k)+' SKUs',st.u?'#cf5a4e':''),box2('Value stuck',m(st.v),'at your price'),box2('Unfulfillable',nn(un),'damaged / customer damaged'),box2('Researching',nn(inv.reduce((t,r)=>t+r.v.totals.researching,0)),'Amazon looking for them'))},
 'Aged stock and storage fees':()=>{const a=mk('aged').sort((p,q)=>q.d.localeCompare(p.d));if(!a.length)return'';const t=a.reduce((x,r)=>{Object.entries(r.v.totals).forEach(([k,v])=>x[k]=(x[k]||0)+v);return x},{});const old=(t.a181_270||0)+(t.a271_365||0)+(t.a365||0);
  return grid2(box2('Stock 180+ days',nn(old),t.available?pc(old/t.available)+' of stock':'',old?'#d0923a':''),box2('Storage next month',m(t.storageNext||0),'estimated'),box2('365+ days',nn(t.a365||0),'highest fees',t.a365?'#cf5a4e':''),box2('Excess units',nn(t.excess||0),'Amazon suggests clearing'))},
 'Inbound shipments':()=>{const r=mk('inbound').sort((p,q)=>q.d.localeCompare(p.d));if(!r.length)return'';const sh2=r.flatMap(x=>x.v.shipments||[]);return `<div class="s" style="margin-bottom:4px">${sh2.length} shipments on their way to Amazon</div>`+list(sh2.slice(0,6).map(s=>[s.name||s.id,s.status.replace(/_/g,' ').toLowerCase()]))},
 'Shopify visits and conversion':(a,e)=>{const s=inRange(mk('shop_sessions'),a,e),c=inRange(mk('shop_checkouts'),a,e);if(!s.length&&!c.length)return'';const se=s.reduce((t,r)=>t+r.v.sessions,0),o=sum(a,e,BRS(),['shopify']).o;
  // visits only when Shopify sent them; abandoned checkouts on their own otherwise
  return grid2(...(se?[box2('Sessions',nn(se)),box2('Conversion',(o/se*100).toFixed(1)+'%','orders ÷ sessions')]:[]),box2('Abandoned checkouts',nn(c.reduce((t,r)=>t+r.v.count,0))),box2('Value left in them',m(c.reduce((t,r)=>t+r.v.value,0)),'','#cf5a4e'))},
 'New vs returning customers':(a,e)=>{const c=inRange(mk('shop_customers'),a,e);if(!c.length)return'';const t=c.reduce((x,r)=>({n:x.n+r.v.newC,re:x.re+r.v.returning,g:x.g+r.v.guest}),{n:0,re:0,g:0}),all=t.n+t.re||1;
  return grid2(box2('New customers',nn(t.n),pc(t.n/all)),box2('Returning',nn(t.re),pc(t.re/all),'#3f9a6b'),box2('Guest checkouts',nn(t.g)),box2('Repeat share',pc(t.re/all),'of known customers'))},
 'Customer cost and lifetime value':(a,e)=>{const c=inRange(mk('shop_customers'),a,e);if(!c.length)return'';const t=c.reduce((x,r)=>({n:x.n+r.v.newC,ns:x.ns+r.v.newSales,rs:x.rs+r.v.returningSales,re:x.re+r.v.returning}),{n:0,ns:0,rs:0,re:0}),meta=ads(a,e).meta,cac=t.n?meta/t.n:NaN;
  return grid2(box2('Cost to win a customer',isFinite(cac)?'$'+cac.toFixed(2):'—','Meta spend ÷ new customers'),box2('New customer order',t.n?'$'+(t.ns/t.n).toFixed(2):'—','first order value'),box2('Returning order',t.re?'$'+(t.rs/t.re).toFixed(2):'—','','#3f9a6b'),box2('First order ÷ cost',isFinite(cac)&&cac?(t.ns/t.n/cac).toFixed(1)+'×':'—','above 1× = first order pays for itself'))},
 'Shopify refunds by product':()=>{const r=mk('shop_refunds').sort((p,q)=>q.d.localeCompare(p.d));if(!r.length)return'';const v=r[0].v,prods={};r.forEach(x=>(x.v.products||[]).forEach(p=>prods[p.name]=(prods[p.name]||0)+p.amount));
  return `<div class="s" style="margin-bottom:4px">last 30 days · ${nn(r.reduce((t,x)=>t+x.v.refunds,0))} refunds · rate ${v.rate}% · ${m(r.reduce((t,x)=>t+x.v.amount,0))}</div>`+list(Object.entries(prods).sort((p,q)=>q[1]-p[1]).slice(0,6).map(([n2,a2])=>[n2,m(a2)]))},
 'Orders to ship':()=>{const r=mk('shop_fulfil').sort((p,q)=>q.d.localeCompare(p.d)).filter(x=>x.v.ages);if(!r.length)return'';   // the first, wrong count (no age split) is never shownconst t=r.reduce((x,y)=>({w:x.w+y.v.waiting,l:x.l+y.v.late,f:x.f+y.v.fulfilledLast24h,o:Math.max(x.o,y.v.oldestHours)}),{w:0,l:0,f:0,o:0});
  // waiting split by age (orders placed in the last 30 days): 0–2 days is normal, 15+ days needs a look
  const A=r.reduce((x,y)=>{const g=y.v.ages||{};return{a:x.a+(g.d0_2||0),b:x.b+(g.d3_7||0),c:x.c+(g.d8_14||0),d:x.d+(g.d15||0)}},{a:0,b:0,c:0,d:0}),hasA=r.some(y=>y.v.ages);
  const od=t.o>=48?Math.round(t.o/24)+' days':t.o+' h';
  const bars=hasA&&t.w?`<div style="margin-top:10px"><div class="s" style="margin-bottom:5px">How long they have waited</div><div style="display:flex;height:12px;border-radius:6px;overflow:hidden;background:#f1f3f7">${[[A.a,'#3f9a6b'],[A.b,'#d0923a'],[A.c,'#d98b5f'],[A.d,'#cf5a4e']].map(([v,c])=>v?`<i style="width:${v/t.w*100}%;background:${c}"></i>`:'').join('')}</div>
   <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:6px;font-size:11.5px">${[['0–2 days',A.a,'#3f9a6b'],['3–7 days',A.b,'#d0923a'],['8–14 days',A.c,'#d98b5f'],['15+ days',A.d,'#cf5a4e']].map(([k,v,c])=>`<div><b style="color:${c};font-size:14px">${nn(v)}</b><div class="s">${k}</div></div>`).join('')}</div></div>`:'';
  return grid2(box2('Waiting to ship',nn(t.w),'Shopify · last 30 days of orders'),box2('Shipped in 24h',nn(t.f),'shipments made'),box2('Late (3+ days)',nn(t.l),'',t.l?'#cf5a4e':'#3f9a6b'),box2('Oldest waiting',od,''))+bars},
};
function drawMis(){if(!MIS||!PD)return;const R=rangeOf(PD.day);PEND.forEach(([tabs,t],i)=>{const el=$('pend'+i),fn=MISR[t];if(!el||!fn)return;let body='';try{body=fn(R.a,R.e)}catch(e){body=''}
 el.classList.toggle('nodata',!body);
 if(body){el.classList.remove('pend');el.innerHTML=`<div class="hd"><div><h2>${t}</h2><div class="s">${R.label}</div></div><span class="soon" style="background:#e6f6ee;color:#3f9a6b">Live</span></div>${body}`}})}
async function load(){try{PD=await LiveData.load();HI=LiveData.hist(PD);$('err').style.display='none';await loadMis();draw();drawMis();}catch(e){$('err').style.display='block';$('err').textContent='Could not read the backend: '+(e.message||e)}}

/* Opened for the first time: read the backend, then keep it fresh. Called by ensureMis() in core/nav.js. */
let started = false;
return function boot() {
  if (started) return;
  started = true;
  // #stock (or #ads, #shop…) opens that section — it used to run at page load, which meant nothing until now
  { const h = location.hash.slice(1), b = h && document.querySelector('#mis #nav [data-t="' + h + '"]'); if (b) b.click(); }
  if (!window.LiveData) { $('err').style.display = 'block'; $('err').textContent = 'The data reader (live-data.js) did not load — check the internet connection.'; }
  else { load(); setInterval(load, 5 * 60 * 1000); }
};
})();
