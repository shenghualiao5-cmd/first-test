// Passes /api/* on to the NAS at home, for networks that cannot reach the tunnel address directly.
// The publisher fills in the current address. No secrets here: the NAS itself checks every request.
const NAS = 'https://convenient-governments-introduces-solution.trycloudflare.com';
const no = (m) => new Response(JSON.stringify({ error: m }), { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
export default async function onRequest({ request }) {
  if (!NAS) return no('家里的电脑还没有连上');
  const u = new URL(request.url), h = new Headers({ 'Accept-Encoding': 'identity' });
  for (const k of ['authorization', 'content-type', 'range', 'if-range']) { const v = request.headers.get(k); if (v) h.set(k, v); }
  const plain = request.method === 'GET' || request.method === 'HEAD';
  try {
    const r = await fetch(NAS + u.pathname + u.search, { method: request.method, headers: h, body: plain ? undefined : await request.arrayBuffer(), redirect: 'manual' });
    if (r.status >= 520) return no('连不上家里的电脑');
    const out = new Headers(); for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition', 'cache-control', 'etag', 'last-modified', 'content-security-policy', 'x-content-type-options', 'referrer-policy', 'x-robots-tag']) { const v = r.headers.get(k); if (v) out.set(k, v); }
    if (!out.has('cache-control')) out.set('cache-control', 'private, no-store');
    return new Response(r.body, { status: r.status, headers: out });
  } catch { return no('连不上家里的电脑'); }
}
