// Keeps the Web Push subscriptions of Forex Pulse, one KV entry per device.
//   POST   /subs  {sub, key, prefs}  from the app: save this device and its bell settings
//   DELETE /subs  {endpoint}         from the app or the bot: forget a device (the endpoint is unguessable)
//   GET    /subs                     from the bot only: list the devices, signed with the site's VAPID key
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const MAX_BYTES = 4096, MAX_AGE = 5 * 60e3;

const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const idOf = async (endpoint) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)))].map((x) => x.toString(16).padStart(2, '0')).join('');

function pushEndpoint(value) {
  try { const u = new URL(value); return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname)) ? u.href : null; } catch { return null; }
}

// The bot signs the current time with the VAPID private key; the public half is on the site.
async function fromBot(request, env) {
  const [ts, sig] = (request.headers.get('Authorization') || '').replace(/^Bot /, '').split('.');
  if (!sig || !(Math.abs(Date.now() - Number(ts)) < MAX_AGE)) return false;
  try {
    const { vapidPublicKey } = await (await fetch(`${env.SITE_URL}/data/config.json?t=${Date.now()}`)).json();
    const key = await crypto.subtle.importKey('raw', b64(vapidPublicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64(sig), new TextEncoder().encode(ts));
  } catch { return false; }
}

export default {
  async fetch(request, env) {
    const site = new URL(env.SITE_URL).origin;
    const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': site, 'Access-Control-Allow-Methods': 'POST, DELETE', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' },
    });
    if (new URL(request.url).pathname !== '/subs') return reply(404, { error: 'not found' });
    if (request.method === 'OPTIONS') return reply(204);

    if (request.method === 'GET') {
      if (!(await fromBot(request, env))) return reply(401, { error: 'bot only' });
      const subs = [];
      let cursor;
      do {
        const page = await env.SUBS.list({ cursor });
        subs.push(...(await Promise.all(page.keys.map((k) => env.SUBS.get(k.name, 'json')))).filter(Boolean));
        cursor = page.list_complete ? null : page.cursor;
      } while (cursor);
      return reply(200, { subs });
    }

    const text = await request.text();
    if (text.length > MAX_BYTES) return reply(413, { error: 'too large' });
    let d; try { d = JSON.parse(text); } catch { return reply(400, { error: 'bad json' }); }

    if (request.method === 'DELETE') {
      const endpoint = pushEndpoint(d?.endpoint);
      if (endpoint) await env.SUBS.delete(await idOf(endpoint));
      return reply(200, { ok: true });
    }
    if (request.method === 'POST') {
      if (request.headers.get('Origin') !== site) return reply(403, { error: 'wrong site' });
      const endpoint = pushEndpoint(d?.sub?.endpoint), { p256dh, auth } = d?.sub?.keys || {};
      if (!endpoint || typeof p256dh !== 'string' || typeof auth !== 'string' || typeof d.key !== 'string') return reply(400, { error: 'bad subscription' });
      await env.SUBS.put(await idOf(endpoint), JSON.stringify({ sub: { endpoint, keys: { p256dh, auth } }, key: d.key, prefs: d.prefs ?? null, at: Date.now() }));
      return reply(200, { ok: true });
    }
    return reply(405, { error: 'method not allowed' });
  },
};
