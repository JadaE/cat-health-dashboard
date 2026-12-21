// Offline shell for the app files. Never touches shared Site Data (/.herenow/) or non-GET requests.
//  - static shell files (icons, manifest): cache-first, so repeat opens are instant
//  - the app page (navigations / HTML): stale-while-revalidate, so the cached page shows at once and updates in the background
//  - anything else same-origin: straight to the network, never cached
// Bump CACHE whenever the shell files change; activate() deletes older cat-health-shell-* caches.
const CACHE='cat-health-shell-v2';
const PREFIX='cat-health-shell-';
const SHELL=['./','./index.html','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
const STATIC=/\/(icon-192\.png|icon-512\.png|manifest\.webmanifest)$/;
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith(PREFIX)&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
const cacheable=r=>r&&r.ok&&r.type!=='opaque';
async function cacheFirst(req){
  const c=await caches.open(CACHE);const hit=await c.match(req);if(hit)return hit;
  const r=await fetch(req);if(cacheable(r))await c.put(req,r.clone());return r;}
// Resolves to the response to show; keeps the background refresh alive with waitUntil when a cached page is returned.
async function staleWhileRevalidate(e){
  const req=e.request,c=await caches.open(CACHE);
  const hit=(await c.match(req))||(await c.match('./index.html'))||(await c.match('./'));
  const update=fetch(req).then(async r=>{if(cacheable(r))await c.put(req,r.clone());return r;}).catch(()=>null);
  if(hit){e.waitUntil(update);return hit;}
  return (await update)||Response.error();}
self.addEventListener('fetch',e=>{
  const req=e.request,u=new URL(req.url);
  if(req.method!=='GET'||u.origin!==location.origin||u.pathname.includes('/.herenow/'))return; // data always goes to the network
  if(req.mode==='navigate'||req.destination==='document'||u.pathname.endsWith('/')||u.pathname.endsWith('.html')){e.respondWith(staleWhileRevalidate(e));return;}
  if(STATIC.test(u.pathname)){e.respondWith(cacheFirst(req));return;}
});
