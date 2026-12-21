// Cat Health UX bundle tests: adaptive sync polling + change probe, re-render only on data/day change,
// scroll kept on redraw, log pagination, chart thinning, photo alt text, chart aria-label, service worker caching.
// Runs in a real browser against the local mock only. APP_URL=http://localhost:<port>/<placeholder>/ node test/jc415-ux.js
const {chromium}=require(__dirname+'/node_modules/playwright-core');
const fs=require('fs'),path=require('path'),vm=require('vm');
const URL_=process.env.APP_URL;if(!URL_){console.error('set APP_URL to the local mock app URL');process.exit(2);}
const API=new URL('.herenow/data/',new URL('../',URL_)).pathname; // /.herenow/data/<collection>
const res=[];const ok=(n,p,x='')=>{res.push(!!p);console.log((p?'PASS ':'FAIL ')+n+(x?' - '+x:''));};
const phone={viewport:{width:393,height:851},deviceScaleFactor:2,isMobile:true,hasTouch:true,timezoneId:'America/Chicago'};
const isList=r=>{const u=new URL(r.url());return u.pathname.startsWith(API)&&r.method()==='GET';};

(async()=>{
const b=await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']});
const errs=[];
async function open(opts={}){const ctx=await b.newContext(phone);const p=await ctx.newPage();
  p.on('pageerror',e=>errs.push(String(e)));p.on('dialog',d=>d.accept());
  if(opts.clock){await p.clock.install();await p.clock.pauseAt(new Date(opts.at||Date.now()+60000));}
  await p.addInitScript(()=>{const f=window.fetch;window.__gets=[];window.fetch=function(u,o){try{const s=String(u&&u.url||u);if(s.includes('/.herenow/data/')&&(!o||!o.method||o.method==='GET'))window.__gets.push({t:Date.now(),q:new URL(s,location.href).search,inm:o&&o.headers&&(o.headers['If-None-Match']||null)});}catch(_){}const pr=f.apply(this,arguments);const rec=window.__gets[window.__gets.length-1];if(rec&&(!o||!o.method||o.method==='GET'))pr.then(r=>{rec.s=r.status;},()=>{});return pr;};});
  if(opts.route)await p.route(u=>u.pathname.startsWith(API),opts.route);
  await p.goto(URL_);await p.tap('[data-who="persona"]');return {ctx,p};}
const dbg=p=>p.evaluate(()=>window.__cats.store.debug());
async function settle(p){for(let i=0;i<40;i++){const d=await dbg(p);if(!d.dirty.length&&d.status!=='busy')return;await p.waitForTimeout(100);} }
// advance fake time in small steps, letting real network replies land in between
// collapse bursts (a probe plus the full pull it triggers) into one poll
const polls=G=>{const o=[];for(const g of G){if(!o.length||g.t-o[o.length-1].t>1000)o.push(g);}return o;};
async function advance(p,ms,log){const step=1000;for(let t=0;t<ms;t+=step){await p.clock.runFor(Math.min(step,ms-t));await p.waitForTimeout(60);}await p.waitForTimeout(150);}
async function seed(p,items){ // write records straight to the mock through the page (same origin)
  await p.evaluate(async items=>{for(const it of items){await fetch(window.__cats.store.api,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(it)});}},items);}
const T0=Date.now()-3*864e5;

// ======================= 1. adaptive polling + change probe (fake clock) =======================
{
  const gets=[];let mode='mock';const H={};
  const {ctx,p}=await open({clock:true,route:async route=>{
    const r=route.request();
    if(r.method()!=='GET')return route.continue();
    gets.push({t:r.__t,inm:r.headers()['if-none-match']||null,q:new URL(r.url()).search});
    if(mode==='429')return route.fulfill({status:429,contentType:'application/json',body:JSON.stringify({error:'slow down',retry_after:15})});
    if(mode==='etag'){const resp=await route.fetch();const body=await resp.text();
      const tag='"v'+require('crypto').createHash('sha1').update(body).digest('hex').slice(0,12)+'"';
      if(r.headers()['if-none-match']===tag)return route.fulfill({status:304,headers:{etag:tag}});
      return route.fulfill({status:200,headers:{etag:tag,'content-type':'application/json'},body});}
    return route.continue();}});
  const getG=()=>p.evaluate(()=>window.__gets);let G=[];await settle(p);await advance(p,1000);
  // baseline: no edits -> 20 s
  await p.evaluate(()=>{window.__gets.length=0;});await advance(p,61000);G=await getG();
  G=polls(G);const gaps=G.slice(1).map((g,i)=>g.t-G[i].t);
  ok('baseline polling is every 20 s (no edits)',gaps.length>=2&&gaps.every(g=>g>=19000&&g<=22000),JSON.stringify(gaps));
  // local edit -> fast 4 s for about a minute, then back to 20 s
  await p.tap('#addCat');await p.fill('#cName','Test Cat Poll');await p.tap('#cSave');await settle(p);
  await p.evaluate(()=>{window.__gets.length=0;});const tEdit=await p.evaluate(()=>Date.now());await advance(p,120000);G=await getG();
  G=polls(G);const after=G.map(g=>g.t-tEdit);
  const fastGaps=G.slice(1).map((g,i)=>g.t-G[i].t).filter((g,i)=>G[i+1].t-tEdit<=60000);
  const laterGaps=G.slice(1).map((g,i)=>g.t-G[i].t).filter((g,i)=>G[i].t-tEdit>65000);
  ok('after a local edit polling is fast (about 4 s) for the first minute',fastGaps.length>=8&&fastGaps.every(g=>g>=3000&&g<=6000),JSON.stringify(fastGaps));
  ok('about a minute after the edit polling is back to 20 s',laterGaps.length>=1&&laterGaps.every(g=>g>=19000&&g<=22000),JSON.stringify(laterGaps)+' all:'+JSON.stringify(after));
  // unchanged polls -> backoff: after 10 quiet polls 40 s, then 60 s cap
  await advance(p,5000);
  await p.evaluate(()=>{window.__gets.length=0;});await advance(p,600000);G=await getG();
  G=polls(G);const bg=G.slice(1).map((g,i)=>g.t-G[i].t);
  ok('quiet polls back off to 40 s and then a 60 s cap',bg.includes(40000)||bg.some(g=>g>=39000&&g<=41000),JSON.stringify(bg));
  ok('backoff never goes past 60 s',bg.length>0&&Math.max(...bg)<=61000&&bg[bg.length-1]>=59000&&bg[bg.length-1]<=61000,JSON.stringify(bg));
  let d=await dbg(p);ok('debug reports the backed-off interval',d.nextMs===60000,JSON.stringify(d));
  // remote change resets to baseline
  await seed(p,[{item_id:'remote1',payload:{id:'remote1',kind:'log',catId:'none',type:'food',at:Date.now(),note:'remote'},changed_at:Date.now(),deleted:false}]);
  await advance(p,65000);d=await dbg(p);
  ok('a remote change resets polling to the 20 s baseline',d.nextMs===20000,JSON.stringify(d));
  ok('remote record arrived',await p.evaluate(()=>window.__cats.state.items.some(x=>x.id==='remote1')));
  // focus / online kick immediately
  await p.evaluate(()=>{window.__gets.length=0;});await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await p.clock.runFor(10);await p.waitForTimeout(400);G=await getG();
  ok('focus triggers an immediate sync',G.length>=1,G.length+' requests');
  await p.evaluate(()=>{window.__gets.length=0;});await p.evaluate(()=>window.dispatchEvent(new Event('online')));await p.clock.runFor(10);await p.waitForTimeout(400);G=await getG();
  ok('online triggers an immediate sync',G.length>=1,G.length+' requests');
  // hidden pauses
  await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  await p.evaluate(()=>{window.__gets.length=0;});await advance(p,120000);G=await getG();
  ok('no polling while the page is hidden',G.length===0,G.length+' requests');
  await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'));});
  await p.clock.runFor(10);await p.waitForTimeout(400);G=await getG();ok('visible again triggers an immediate sync',G.length>=1,G.length+' requests');
  // 429 -> wait at least 15 s
  mode='429';await p.evaluate(()=>window.__cats.store.syncNow());await p.clock.runFor(10);await p.waitForTimeout(400);
  await p.evaluate(()=>{window.__gets.length=0;});await advance(p,12000);const during=(await getG()).length;await advance(p,5000);G=await getG();mode='mock';
  ok('HTTP 429 backs off for 15 s',during===0&&G.length>=1,'during12s='+during+' after='+G.length);
  if(false){
  await p.evaluate(()=>{window.__gets.length=0;});await advance(p,12000);const during=(await getG()).length;await advance(p,5000);mode='mock';G=await getG();
  ok('HTTP 429 backs off for 15 s',during===0&&G.length>=1,'during12s='+during+' after='+G.length);
  }
  await advance(p,2000);
  await ctx.close();
}
{
  // change probe with ETag/304: unchanged -> 304 and no full download; changed -> full pull sees it
  const gets=[];let etagOn=true;
  const {ctx,p}=await open({clock:true,route:async route=>{
    const r=route.request();if(r.method()!=='GET')return route.continue();
    const resp=await route.fetch();const body=await resp.text();
    gets.push({q:new URL(r.url()).search,inm:r.headers()['if-none-match']||null});
    if(!etagOn)return route.fulfill({status:200,contentType:'application/json',body});
    const tag='"v'+require('crypto').createHash('sha1').update(body).digest('hex').slice(0,12)+'"';
    if(r.headers()['if-none-match']===tag){gets[gets.length-1].r304=true;return route.fulfill({status:304,headers:{etag:tag}});}
    return route.fulfill({status:200,headers:{etag:tag,'content-type':'application/json'},body});}});
  const getG=()=>p.evaluate(()=>window.__gets);let G=[];await settle(p);await advance(p,1000);
  await p.evaluate(()=>{window.__gets.length=0;});await advance(p,21000);G=await getG();
  ok('probe sends If-None-Match with the stored ETag',G.some(g=>g.inm),JSON.stringify(G));
  ok('unchanged data answers 304 and the full download is skipped',G.length>=1&&G.every(g=>g.s===304&&!g.q.includes('cursor')),JSON.stringify(G));
  await seed(p,[{item_id:'remote2',payload:{id:'remote2',kind:'log',catId:'none',type:'food',at:Date.now(),note:'remote two'},changed_at:Date.now(),deleted:false}]);
  await advance(p,21000);
  ok('changed data on the server reaches the phone through the probe',await p.evaluate(()=>window.__cats.state.items.some(x=>x.id==='remote2')));
  await ctx.close();
}
{
  // server without ETag (the plain mock): the page fingerprint skips the download only when safe; changes still arrive
  const gets=[];
  const {ctx,p}=await open({clock:true});
  p.on('request',r=>{if(isList(r))gets.push(new URL(r.url()).search);});
  await settle(p);await advance(p,1000);
  gets.length=0;await advance(p,21000);
  ok('no-ETag server: an unchanged poll makes one small list request (no full re-download)',gets.length===1,JSON.stringify(gets));
  await seed(p,[{item_id:'remote3',payload:{id:'remote3',kind:'log',catId:'none',type:'food',at:Date.now(),note:'remote three'},changed_at:Date.now(),deleted:false}]);
  await advance(p,21000);
  ok('no-ETag server: a new record still reaches the phone',await p.evaluate(()=>window.__cats.state.items.some(x=>x.id==='remote3')));
  await ctx.close();
}

// ======================= 2-4. rendering, pagination, chart, a11y =======================
{
  const {ctx,p}=await open();await settle(p);
  const catId=await p.evaluate(async()=>{
    const st=window.__cats.store.load();const t=Date.now();
    const c={id:'uxcat1',kind:'cat',name:'Test <b>"Cat"</b> & Co',photo:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',createdAt:t,updatedAt:t};
    st.items.push(c);
    for(let i=0;i<95;i++)st.items.push({id:'uxlog'+i,kind:'log',catId:c.id,type:i%3===0?'weight':'food',weightLb:i%3===0?8+(i%7)/10:undefined,at:t-(i+1)*3600e3,note:'entry '+i,createdAt:t,updatedAt:t});
    window.__cats.store.save(st);return c.id;});
  await p.reload();await p.waitForTimeout(500);await settle(p);
  await p.tap('[data-open="uxcat1"]');await p.waitForTimeout(300);
  // pagination
  let n=await p.$$eval('ul.log li',e=>e.length);
  ok('log list shows the latest 40 entries at first',n===40,n+' shown');
  const btn=await p.textContent('#showOlder').catch(()=>'');
  ok('"Show older" button says how many remain',/Show older \(55 more\)/.test(btn),btn);
  // make the page tall and scroll down
  await p.evaluate(()=>window.scrollTo(0,600));const y0=await p.evaluate(()=>window.scrollY);
  await p.evaluate(()=>document.querySelector('#showOlder').click());await p.waitForTimeout(200);
  n=await p.$$eval('ul.log li',e=>e.length);
  ok('"Show older" loads the next 40',n===80,n+' shown');
  const y1=await p.evaluate(()=>window.scrollY);
  ok('"Show older" keeps the scroll position',y0>0&&Math.abs(y1-y0)<5,y0+' -> '+y1);
  await p.evaluate(()=>document.querySelector('#showOlder').click());await p.waitForTimeout(200);
  n=await p.$$eval('ul.log li',e=>e.length);
  ok('third batch shows every entry and hides the button',n===95&&!(await p.$('#showOlder')),n+' shown');
  await p.tap('[data-f="weight"]');await p.waitForTimeout(200);
  n=await p.$$eval('ul.log li',e=>e.length);
  ok('another filter starts again at its own first page',n===32,n+' shown');
  await p.tap('[data-f="all"]');await p.waitForTimeout(200);
  n=await p.$$eval('ul.log li',e=>e.length);
  ok('coming back to All keeps its expanded list',n===95,n+' shown');
  // alt text
  const headAlt=await p.getAttribute('.top .av img','alt');
  ok('detail header photo alt is "Photo of <name>" and escaped',headAlt==='Photo of Test <b>"Cat"</b> & Co'&&(await p.$$eval('.top .av img',e=>e.length))===1,JSON.stringify(headAlt));
  ok('cat name in header is escaped (no injected <b>)',(await p.$$eval('.top h2 b',e=>e.length))===0);
  await p.tap('#editCat');await p.waitForTimeout(200);
  const prevAlt=await p.getAttribute('#cPhotoPrev img','alt');
  ok('editor photo preview alt is "Photo of <name>"',prevAlt==='Photo of Test <b>"Cat"</b> & Co',JSON.stringify(prevAlt));
  ok('preview alt has no injected element',(await p.$$eval('#cPhotoPrev b',e=>e.length))===0);
  await p.fill('#cName','Renamed "Cat"');await p.waitForTimeout(100);
  ok('preview alt follows the typed name, escaped',(await p.getAttribute('#cPhotoPrev img','alt'))==='Photo of Renamed "Cat"');
  await p.tap('#cCancel');
  // chart aria
  const al=await p.getAttribute('svg.chart','aria-label');
  const latest=await p.evaluate(()=>{const w=window.__cats.state.items.filter(x=>x.catId==='uxcat1'&&x.type==='weight').sort((a,b)=>b.at-a.at)[0];return (Math.round(w.weightLb*100)/100)+' lb';});
  ok('weight chart aria-label includes the latest weight',al==='Weight over time, latest '+latest,al+' / '+latest);
  await p.tap('#backBtn');await p.waitForTimeout(300);
  const listAlt=await p.getAttribute('.cat .av img','alt');
  ok('compact list row photo keeps decorative alt=""',listAlt==='',JSON.stringify(listAlt));

  // re-render skip on the 60 s timer: mark the DOM, fire the timer, see if the node survived
  await p.tap('[data-open="uxcat1"]');await p.waitForTimeout(300);
  await ctx.close();
}
{
  // timer with fake clock
  const {ctx,p}=await open({clock:true});await settle(p);
  await p.evaluate(()=>{const st=window.__cats.store.load();const t=Date.now();
    if(!st.items.some(x=>x.id==='uxcat1')){st.items.push({id:'uxcat1',kind:'cat',name:'Test Cat Two',createdAt:t,updatedAt:t});
      for(let i=0;i<95;i++)st.items.push({id:'tlog'+i,kind:'log',catId:'uxcat1',type:'food',at:t-(i+1)*600e3,note:'entry '+i,createdAt:t,updatedAt:t});
      window.__cats.store.save(st);}});
  await p.reload();await p.waitForTimeout(300);
  await settle(p);await advance(p,500);
  const homeAgo=async()=>p.$$eval('[data-due-ago]',e=>e.map(x=>x.textContent));
  ok('home "last entry" relative time is marked for in-place updates',(await homeAgo()).length>=1,JSON.stringify(await homeAgo()));
  await p.evaluate(()=>{document.querySelector('#main').firstElementChild.__mark=1;});
  const agoBefore=(await homeAgo()).join('|');
  await advance(p,180000);
  const kept=await p.evaluate(()=>document.querySelector('#main').firstElementChild.__mark===1);
  ok('60 s timer does not rebuild the page when data and day are unchanged',kept);
  const agoAfter=(await homeAgo()).join('|');
  ok('relative time labels are updated in place by the timer',agoBefore!==agoAfter,agoBefore+' -> '+agoAfter);
  // scroll kept when data changes on the same view
  await p.tap('[data-open="uxcat1"]');await p.waitForTimeout(200);
  await p.evaluate(()=>window.scrollTo(0,900));const s0=await p.evaluate(()=>window.scrollY);
  await p.evaluate(()=>document.querySelector('#main').firstElementChild.__mark=2);
  await seed(p,[{item_id:'remoteUX',payload:{id:'remoteUX',kind:'log',catId:'uxcat1',type:'water',at:Date.now(),note:'remote water',createdAt:Date.now()},changed_at:Date.now()+5,deleted:false}]);
  await p.evaluate(()=>window.__cats.store.syncNow());await p.clock.runFor(10);await p.waitForTimeout(800);
  const arrived=await p.evaluate(()=>window.__cats.state.items.some(x=>x.id==='remoteUX'));
  const redrawn=await p.evaluate(()=>document.querySelector('#main').firstElementChild.__mark!==2);
  const s1=await p.evaluate(()=>window.scrollY);
  ok('remote change redraws the cat view',arrived&&redrawn,'arrived='+arrived+' redrawn='+redrawn);
  ok('redraw on the same view keeps the scroll position',s0>0&&Math.abs(s1-s0)<5,s0+' -> '+s1);
  // unchanged sync callback does not redraw
  await p.evaluate(()=>document.querySelector('#main').firstElementChild.__mark=3);
  await p.evaluate(()=>window.__cats.store.syncNow());await p.clock.runFor(10);await p.waitForTimeout(600);await advance(p,1000);
  ok('sync with no change does not rebuild the page',await p.evaluate(()=>document.querySelector('#main').firstElementChild.__mark===3));
  // navigation to home starts at top
  await p.tap('#backBtn');await p.waitForTimeout(300);
  ok('going back home still works',await p.isVisible('#addCat'));
  await ctx.close();
}
{
  // chart thinning
  const {ctx,p}=await open();await settle(p);
  await p.evaluate(()=>{const st=window.__cats.store.load();const t=Date.now();
    st.items.push({id:'chartcat',kind:'cat',name:'Test Cat Chart',createdAt:t,updatedAt:t});
    for(let i=0;i<300;i++){const w=i===17?3.3:i===250?14.8:9+Math.sin(i/9);st.items.push({id:'cw'+i,kind:'log',catId:'chartcat',type:'weight',weightLb:Math.round(w*100)/100,at:t-(300-i)*864e5/2,createdAt:t,updatedAt:t});}
    st.items.push({id:'onecat',kind:'cat',name:'Test Cat One',createdAt:t+1,updatedAt:t});
    st.items.push({id:'ow1',kind:'log',catId:'onecat',type:'weight',weightLb:9.2,at:t-864e5,createdAt:t,updatedAt:t});
    window.__cats.store.save(st);});
  await p.reload();await p.waitForTimeout(300);await settle(p);
  await p.tap('[data-open="chartcat"]');await p.waitForTimeout(300);
  const info=await p.evaluate(()=>{const s=document.querySelector('svg.chart');const d=s.querySelector('path').getAttribute('d');
    const xs=d.split(/[ML]/).filter(Boolean).map(q=>+q.split(',')[0]);const ys=d.split(/[ML]/).filter(Boolean).map(q=>+q.split(',')[1]);
    return {pts:+s.dataset.points,total:+s.dataset.total,circles:s.querySelectorAll('circle').length,firstX:xs[0],lastX:xs[xs.length-1],minY:Math.min(...ys)+4,maxY:Math.max(...ys)-4,labels:[...s.querySelectorAll('text')].map(t=>t.textContent),aria:s.getAttribute('aria-label')};});
  ok('chart with 300 weigh-ins draws at most 120 points',info.pts<=120&&info.pts>=100&&info.total===300,JSON.stringify(info));
  ok('chart dots are capped at 30',info.circles<=30&&info.circles>0,info.circles+' circles');
  ok('thinned chart keeps first and latest points (line spans full width)',Math.abs(info.firstX-38)<0.2&&Math.abs(info.lastX-330)<0.2,info.firstX+' .. '+info.lastX);
  const ys=await p.evaluate(()=>document.querySelector('svg.chart path').getAttribute('d').split(/[ML]/).filter(Boolean).map(q=>+q.split(',')[1]));
  const tickY=await p.evaluate(()=>[...document.querySelectorAll('svg.chart line')].map(l=>+l.getAttribute('y1')));
  // tick lines sit at y0, middle, y1 of the padded range; the lowest weight is 15%+ of the range above the bottom tick, highest below the top tick
  ok('thinned chart draws the lowest and highest weights',Math.abs(Math.max(...ys)-128.77)<0.3&&Math.abs(Math.min(...ys)-27.23)<0.3,JSON.stringify({ys:[Math.min(...ys),Math.max(...ys)],plot:[info.minY,info.maxY]}));
  if(false){const lab=info.labels.map(Number);
  ok('thinned chart keeps the lowest and highest weights (axis from all weigh-ins, extremes drawn)',Math.min(...lab)<4&&Math.max(...lab)>14,JSON.stringify(info.labels));}
  await p.tap('#backBtn');await p.waitForTimeout(200);
  await p.tap('[data-open="onecat"]');await p.waitForTimeout(300);
  const one=await p.evaluate(()=>{const s=document.querySelector('svg.chart');return {c:s.querySelectorAll('circle').length,a:s.getAttribute('aria-label')};});
  ok('chart with one weigh-in draws its dot and labels the latest value',one.c===1&&one.a==='Weight over time, latest 9.2 lb (1 weigh-in)',JSON.stringify(one));
  await p.tap('#backBtn');await p.waitForTimeout(200);
  // small chart keeps all dots
  await p.tap('[data-open="uxcat1"]');await p.waitForTimeout(200);
  const small=await p.evaluate(()=>{const s=document.querySelector('svg.chart');return s?{c:s.querySelectorAll('circle').length,p:+s.dataset.points}:null;});
  ok('chart with 32 points draws dots only for the latest 30',small&&small.p>30&&small.p<=120&&small.c===30,JSON.stringify(small));
  await ctx.close();
}

// ======================= 5. service worker =======================
{
  const src=fs.readFileSync(path.join(__dirname,'..','src','assets','sw.js'),'utf8');
  const listeners={},stores=new Map();let netCalls=[];let netBody='network';
  const mkRes=(body,extra={})=>({ok:true,status:200,type:'basic',body,clone(){return mkRes(body,extra);},...extra});
  const key=r=>typeof r==='string'?new URL(r,'https://app.test/p/').href:r.url;
  const caches={async open(n){if(!stores.has(n))stores.set(n,new Map());const m=stores.get(n);
      return {async addAll(list){for(const u of list)m.set(key(u),mkRes('cached:'+u));},async match(r){return m.get(key(r));},async put(r,v){m.set(key(r),v);}};},
    async keys(){return [...stores.keys()];},async delete(n){return stores.delete(n);}};
  const self={addEventListener:(t,f)=>listeners[t]=f,skipWaiting:async()=>{},clients:{claim:async()=>{}},location:{origin:'https://app.test'}};
  const fetchMock=async r=>{const u=key(r);netCalls.push(u);if(netBody===null)throw new Error('offline');return mkRes(netBody+':'+u);};
  vm.runInNewContext(src,{self,caches,fetch:fetchMock,URL,Response:{error:()=>({error:true})},location:self.location,Promise});
  const name=(src.match(/const CACHE='([^']+)'/)||[])[1];
  ok('service worker cache name is versioned',/^cat-health-shell-v\d+$/.test(name||''),name);
  stores.set('cat-health-shell-v1',new Map());stores.set('other-cache',new Map());
  let waited;listeners.install({waitUntil:p=>waited=p});await waited;
  ok('install precaches the shell into the current cache',stores.get(name)&&stores.get(name).size===5);
  listeners.activate({waitUntil:p=>waited=p});await waited;
  ok('activate deletes old shell cache versions',!stores.has('cat-health-shell-v1')&&stores.has(name));
  ok('activate leaves unrelated caches alone',[...stores.keys()].includes('other-cache'));
  const run=async(req)=>{let resp=null,handled=false;const waits=[];listeners.fetch({request:req,respondWith:p=>{handled=true;resp=p;},waitUntil:p=>waits.push(p)});
    const r=handled?await resp:null;await Promise.all(waits);return {handled,r};};
  const R=(u,o={})=>({url:new URL(u,'https://app.test/p/').href,method:o.method||'GET',mode:o.mode||'cors',destination:o.destination||''});
  // cache-first static
  netCalls=[];let x=await run(R('icon-192.png'));
  ok('static shell asset is served from cache without a network request',x.handled&&x.r&&String(x.r.body).startsWith('cached:')&&netCalls.length===0,JSON.stringify({b:x.r&&x.r.body,netCalls}));
  stores.get(name).delete('https://app.test/p/icon-512.png');netCalls=[];x=await run(R('icon-512.png'));
  ok('static shell asset not in cache comes from the network and is cached',x.r&&String(x.r.body).startsWith('network:')&&netCalls.length===1&&stores.get(name).has('https://app.test/p/icon-512.png'));
  netCalls=[];x=await run(R('manifest.webmanifest'));
  ok('manifest is cache-first',x.handled&&netCalls.length===0);
  // stale-while-revalidate html
  netCalls=[];netBody='fresh';x=await run(R('./',{mode:'navigate',destination:'document'}));
  ok('navigation returns the cached page immediately',x.handled&&String(x.r.body).startsWith('cached:'),x.r&&x.r.body);
  ok('navigation refreshes the cached page in the background',netCalls.length===1&&String(stores.get(name).get('https://app.test/p/').body).startsWith('fresh:'),JSON.stringify(netCalls));
  for(const k of [...stores.get(name).keys()])if(/\/$|index\.html$/.test(k))stores.get(name).delete(k);
  netCalls=[];x=await run(R('index.html',{mode:'navigate',destination:'document'}));
  ok('navigation with nothing cached falls back to the network',x.r&&String(x.r.body).startsWith('fresh:')&&netCalls.length===1);
  netBody=null;x=await run(R('index.html',{mode:'navigate',destination:'document'}));
  ok('offline navigation still shows the cached page',x.handled&&x.r&&String(x.r.body).startsWith('fresh:'));
  stores.get(name).clear();x=await run(R('index.html',{mode:'navigate',destination:'document'}));
  ok('offline navigation with nothing cached does not throw',x.handled&&x.r&&x.r.error===true);
  netBody='network';
  // exclusions
  x=await run(R('/.herenow/data/anything?limit=100'));ok('Site Data requests (/.herenow/) are never handled or cached',!x.handled);
  x=await run(R('/p/.herenow/data/x'));ok('Site Data under the app path is never handled',!x.handled);
  x=await run(R('icon-192.png',{method:'POST'}));ok('non-GET requests are never handled',!x.handled);
  x=await run({url:'https://other.test/icon-192.png',method:'GET',mode:'cors',destination:''});ok('cross-origin requests are never handled',!x.handled);
  netCalls=[];x=await run(R('something.json'));ok('other same-origin files go straight to the network (not cached)',!x.handled);
}

ok('no page errors',errs.length===0,errs.join(' | '));
await b.close();const f=res.filter(x=>!x).length;console.log(f?f+' FAILED':'ALL PASSED ('+res.length+')');process.exit(f?1:0);
})().catch(e=>{console.error(e);process.exit(2);});
