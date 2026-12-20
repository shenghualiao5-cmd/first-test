// A private, in-memory byte stream. Never cache files or intercept normal network routes.
self.addEventListener('install', e => e.waitUntil(self.skipWaiting()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
// Bind opaque per-video keys to their owning tab. Some native media
// requests have an empty clientId. Never send a key or bytes to all tabs.
const owners = new Map(), waiting = new Map();
function remember(key,id) {
  const old = owners.get(key);
  if (old) return old.id === id ? old : null;
  if (owners.size >= 64) owners.delete(owners.keys().next().value);
  const item = {id};
  owners.set(key,item);
  for (const done of waiting.get(key) || []) done(item);
  return item;
}
self.addEventListener('message', e => {
  if (e.source?.type === 'window' && e.source.id && e.data?.enas === 'bind' &&
      /^[a-f0-9]{32}$/.test(e.data.key)) remember(e.data.key,e.source.id);
});
let lastAsk = 0;
function lookup(key,id) {
  if (id) return remember(key,id);
  if (owners.has(key)) return owners.get(key);
  if (waiting.size >= 16) return null;
  // A freshly resumed worker may have lost its in-memory map. Ask pages
  // to re-register their own keys, never reveal the requested key.
  return new Promise(resolve => {
    let group = waiting.get(key);
    if (!group) waiting.set(key,group = new Set());
    function done(item) {
      clearTimeout(timer); group.delete(done);
      if (!group.size) waiting.delete(key);
      resolve(item);
    }
    const timer = setTimeout(done,800);
    group.add(done);
    if (Date.now()-lastAsk > 250) {
      lastAsk = Date.now();
      self.clients.matchAll({type:'window'}).then(windows => {
        for (const c of windows) c.postMessage({enas:'rebind'});
      }).catch(() => {});
    }
  });
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin || !/^\/__enas\/[a-f0-9]{32}$/.test(u.pathname)) return;
  e.respondWith(serve(e, u.pathname.slice(8)).catch(() => new Response(null,{status:503})));
});
async function serve(e, key) {
  if (!['GET','HEAD'].includes(e.request.method) || e.request.mode === 'navigate') return new Response(null,{status:404});
  const owner = await lookup(key,e.clientId), c = owner && await self.clients.get(owner.id);
  if (!c) return new Response(null,{status:404});
  const range = e.request.headers.get('range'), m = range && /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  const suffix = m && !m[1], headOnly = e.request.method === 'HEAD';
  let pos = m && m[1] ? +m[1] : 0, stop = m && m[2] ? +m[2] : Number.MAX_SAFE_INTEGER;
  let closed = false, cancel;
  const abort = () => { closed = true; cancel?.(); };
  const finish = () => e.request.signal?.removeEventListener('abort',abort);
  const read = (from,n) => new Promise((resolve,reject) => {
    if (closed || e.request.signal?.aborted) return reject(Error('Cancelled'));
    const {port1,port2} = new MessageChannel();
    function done(data) {
      clearTimeout(timer); port1.close(); cancel = null;
      if (!closed && data?.bytes?.byteLength && data.bytes.byteLength <= n &&
          Number.isSafeInteger(data.size) && data.size >= from+data.bytes.byteLength &&
          /^video\/[\w.+-]+$/.test(data.type)) resolve(data);
      else reject(Error('Direct stream interrupted'));
    }
    cancel = () => { try { port1.postMessage({enas:'cancel'}); } finally { done(); } };
    const timer = setTimeout(cancel,7000);
    port1.onmessage = ev => done(ev.data);
    try { c.postMessage({enas:'read',key,from,length:n},[port2]); } catch { done(); }
  });
  e.request.signal?.addEventListener('abort',abort,{once:true});
  let head;
  try {
    if (!owner.size) {
      const direct = !headOnly && !pos && !suffix && (!range || m);
      const first = await read(0,direct ? Math.min(49152,stop+1) : 1);
      owner.size = first.size; owner.type = first.type;
      if (direct) head = first;
    }
    const size = owner.size;
    if (range && (!m || !Number.isSafeInteger(pos) || !Number.isSafeInteger(stop) ||
        pos >= size || stop < pos || (suffix && (!m[2] || !stop)))) {
      finish();
      return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size,'Cache-Control':'no-store'}});
    }
    if (suffix) { pos = Math.max(0,size-stop); stop = size-1; }
    stop = Math.min(stop,size-1);
    if (!headOnly && !head) head = await read(pos,Math.min(49152,stop-pos+1));
  } catch (err) { finish(); throw err; }
  const headers = {'Content-Type':owner.type,'Content-Length':String(stop-pos+1),'Accept-Ranges':'bytes','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if (range) headers['Content-Range'] = 'bytes '+pos+'-'+stop+'/'+owner.size;
  if (headOnly) finish();
  const body = headOnly ? null : new ReadableStream({
    async pull(controller) {
      try {
        const data = head || await read(pos,Math.min(262144,stop-pos+1));
        head = null;
        if (closed) { finish(); controller.close(); return; }
        if (data.size !== owner.size || data.type !== owner.type) throw Error('File changed');
        pos += data.bytes.byteLength;
        controller.enqueue(new Uint8Array(data.bytes));
        if (pos>stop) { finish(); controller.close(); }
      } catch (err) { finish(); throw err; }
    },
    cancel() { finish(); abort(); }
  });
  return new Response(body, {status:range?206:200,headers});
}
