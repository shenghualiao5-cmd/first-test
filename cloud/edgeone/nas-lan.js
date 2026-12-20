// A private, in-memory byte stream. Never cache files or intercept normal network routes.
self.addEventListener('install', e => e.waitUntil(self.skipWaiting()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin || !/^\/__enas\/[a-f0-9]{32}$/.test(u.pathname)) return;
  e.respondWith(serve(e, u.pathname.slice(8)).catch(() => new Response(null,{status:503})));
});
async function serve(e, key) {
  const c = e.clientId && await self.clients.get(e.clientId);
  if (!c || !['GET','HEAD'].includes(e.request.method)) return new Response(null,{status:404});
  const range = e.request.headers.get('range'), m = range && /^bytes=(\d+)-(\d*)$/i.exec(range);
  let pos = m ? +m[1] : 0, stop = m && m[2] ? +m[2] : Number.MAX_SAFE_INTEGER;
  if ((range && !m) || !Number.isSafeInteger(pos) || !Number.isSafeInteger(stop) || stop < pos) return new Response(null,{status:416});
  let closed = false, cancel;
  const read = n => new Promise((resolve,reject) => {
    const {port1,port2} = new MessageChannel();
    function done(data) {
      clearTimeout(timer); port1.close(); cancel = null;
      if (!closed && data?.bytes?.byteLength && data.bytes.byteLength <= n) resolve(data);
      else reject(Error('Direct stream interrupted'));
    }
    const timer = setTimeout(done,4500);
    cancel = () => done();
    port1.onmessage = ev => done(ev.data);
    c.postMessage({enas:'read',key,from:pos,length:Math.min(n,stop-pos+1)},[port2]);
  });
  const first = await read(e.request.method === 'HEAD' ? 1 : 98304);
  stop = Math.min(stop,first.size-1);
  const headers = {'Content-Type':first.type,'Content-Length':String(stop-pos+1),'Accept-Ranges':'bytes','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if (range) headers['Content-Range'] = 'bytes '+pos+'-'+stop+'/'+first.size;
  let head = first;
  const body = e.request.method === 'HEAD' ? null : new ReadableStream({
    async pull(controller) {
      const data = head || await read(524288);
      head = null;
      if (closed) return;
      if (data.size !== first.size || data.type !== first.type) throw Error('File changed');
      pos += data.bytes.byteLength;
      controller.enqueue(new Uint8Array(data.bytes));
      if (pos>stop) controller.close();
    },
    cancel() { closed = true; cancel?.(); }
  });
  return new Response(body, {status:range?206:200,headers});
}
