// JC-424 test: cat photos are shown/saved only if they are https: links or data:image/ pictures.
// Runs in a real browser against the local mock only (placeholder values), never the live site.
//   APP_URL=http://localhost:8787/<path>/ node test/jc424-photo-urls.js
const {chromium}=require(__dirname+'/node_modules/playwright-core');
const URL_=process.env.APP_URL;if(!URL_){console.error('set APP_URL to the local mock app URL');process.exit(2);}
const res=[];const ok=(n,p,x='')=>{res.push(p);console.log((p?'PASS ':'FAIL ')+n+(x?' - '+x:''));};
const GOOD_DATA='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ';
const CASES=[ // [label, stored value, should it be kept?]
  ['https link','https://example.invalid/cat.jpg',true],
  ['data:image jpeg',GOOD_DATA,true],
  ['data:image png (upper case scheme)','DATA:IMAGE/PNG;base64,iVBORw0KGgo',true],
  ['http link','http://example.invalid/cat.jpg',false],
  ['javascript: url','javascript:alert(1)',false],
  ['data:text/html','data:text/html;base64,PHNjcmlwdD4=',false],
  ['file: url','file:///etc/passwd',false],
  ['blob: url','blob:https://example.invalid/abc',false],
  ['ftp link','ftp://example.invalid/cat.jpg',false],
  ['protocol-relative link','//example.invalid/cat.jpg',false],
  ['relative path','cat.jpg',false],
  ['leading-space javascript','  javascript:alert(1)',false],
  ['tab inside scheme','java\tscript:alert(1)',false],
  ['empty string','',false],
  ['not a string (object)',{a:1},false],
  ['not a string (number)',42,false],
  ['null',null,false]];
(async()=>{
const b=await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']});
const ctx=await b.newContext({viewport:{width:393,height:851},isMobile:true,hasTouch:true});
const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));p.on('dialog',d=>d.accept());
// block every outside request so a hostile photo link can't reach the network; count what was tried
const outside=[];await p.route(u=>!/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(u.toString())&&!u.toString().startsWith('data:'),r=>{outside.push(r.request().url());r.abort();});
await p.goto(URL_);await p.waitForTimeout(500);await p.tap('[data-who="persona"]');
await p.waitForFunction(()=>{const d=window.__cats.store.debug();return d.status==='ok'&&d.synced;},null,{timeout:20000});
// 1. the safePhoto filter itself
for(const [l,v,keep] of CASES){const out=await p.evaluate(v=>window.__cats.safePhoto(v),v);
  ok('safePhoto '+(keep?'keeps ':'drops ')+l,keep?out===v:out==='',keep?'':'got '+JSON.stringify(out).slice(0,40));}
// 2. rendering: put one cat per case straight into the app's state (as a bad record from sync would) and look at the page
await p.evaluate(cases=>{const s=window.__cats.state;cases.forEach((c,i)=>s.items.push({id:'t'+i,kind:'cat',name:'Cat'+i,photo:c[1],updatedAt:Date.now()}));},CASES.map(c=>[c[0],c[1]]));
await p.evaluate(()=>{window.__cats.store.save(window.__cats.state);});
await p.reload();await p.waitForTimeout(500);
const shown=await p.evaluate(()=>[...document.querySelectorAll('.cat')].map(el=>({n:el.querySelector('.nm').textContent.replace(/symptom.*/,''),src:(el.querySelector('.av img')||{}).getAttribute?el.querySelector('.av img').getAttribute('src'):null})));
for(let i=0;i<CASES.length;i++){const [l,v,keep]=CASES[i];const row=shown.find(x=>x.n.startsWith('Cat'+i)&&x.n.length===('Cat'+i).length);
  if(!row){ok('home shows card for '+l,false);continue;}
  ok('home '+(keep?'shows photo for ':'shows initial, no <img>, for ')+l,keep?row.src===v:row.src===null);}
// 3. no hostile link was ever requested; no script ran
ok('no http:, ftp: or file: photo was ever requested',outside.every(u=>!/^(http:|ftp:|file:)/i.test(u)),outside.length+' https request(s) were blocked by the test');
ok('no page errors',errs.length===0,errs.join(' | ').slice(0,200));
// 4. editing a cat with a bad stored photo and saving drops it; a good one survives
const idx=CASES.findIndex(c=>c[0]==='javascript: url'),gi=CASES.findIndex(c=>c[0]==='https link');
for(const [i,keep] of [[idx,false],[gi,true]]){
  await p.tap('[data-open="t'+i+'"]');await p.tap('#editCat');await p.waitForTimeout(200);
  ok('edit dialog opens for case '+i,await p.evaluate(()=>document.querySelector('#catDlg').open));
  const prev=await p.evaluate(()=>!!document.querySelector('#cPhotoPrev img'));ok('edit preview '+(keep?'shows':'hides')+' the photo',prev===keep);
  await p.tap('#cSave');await p.waitForTimeout(200);
  const stored=await p.evaluate(i=>window.__cats.state.items.find(x=>x.id==='t'+i).photo,i);
  ok('saved photo is '+(keep?'kept':'cleared'),keep?stored===CASES[i][1]:stored==='');
  await p.evaluate(()=>{const b=document.querySelector('#backBtn');if(b&&!b.hidden)b.click();});await p.waitForTimeout(150);}
// 5. a real upload still works (small picture picked by the user)
await p.evaluate(()=>{window.__cats.state.items=window.__cats.state.items.filter(x=>!/^t\d+$/.test(x.id));window.__cats.store.save(window.__cats.state);});
await p.reload();await p.waitForTimeout(400);await p.tap('#addCat');await p.fill('#cName','Upload Test');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
await p.setInputFiles('#cPhoto',{name:'c.png',mimeType:'image/png',buffer:png});await p.waitForTimeout(500);
ok('uploaded photo shows in the edit preview',await p.evaluate(()=>!!document.querySelector('#cPhotoPrev img')));
await p.tap('#cSave');await p.waitForTimeout(200);
const up=await p.evaluate(()=>window.__cats.state.items.find(x=>x.name==='Upload Test').photo);
ok('uploaded photo is saved as a data:image/ picture',/^data:image\//.test(up),up.slice(0,22));
// clean up the test cat (tombstone) so the mock holds nothing of ours
await p.evaluate(()=>{window.__cats.state.items=window.__cats.state.items.filter(x=>x.name!=='Upload Test');window.__cats.store.save(window.__cats.state);});
await b.close();
const f=res.filter(x=>!x).length;console.log('\nTOTAL pass='+(res.length-f)+' fail='+f);process.exit(f?1:0);
})().catch(e=>{console.error('ERROR',e);process.exit(1);});
