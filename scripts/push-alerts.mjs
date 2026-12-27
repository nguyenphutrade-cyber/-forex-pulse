// Sends lock-screen alerts through ntfy (https://ntfy.sh) after each data refresh.
// Reads the freshly written site/data/*.json, keeps dedupe state in a JSON file that
// the workflow carries between runs with actions/cache. No API keys needed.
import { readFile, writeFile } from "node:fs/promises";
import { sign, createPrivateKey } from "node:crypto";
import "../site/bias.js";

const DATA = process.argv[2] || "site/data";
const STATE = process.argv[3] || ".alert-state/state.json";
const TOPIC = process.env.NTFY_TOPIC;
const SERVER = (process.env.NTFY_SERVER || "https://ntfy.sh").replace(/\/$/, "");
const SITE = process.env.SITE_URL || "";
const PUSH_API = (process.env.PUSH_API || "").replace(/\/$/, ""); // worker/: where the app registers devices for Web Push
if (!TOPIC) { console.log("NTFY_TOPIC not set, skipping alerts"); process.exit(0); }

const load = async (f, d) => { try { return JSON.parse(await readFile(f, "utf8")); } catch { return d; } };
const market = await load(`${DATA}/market.json`, {});
const cal = await load(`${DATA}/calendar.json`, { events: [] });
const news = await load(`${DATA}/news.json`, { news: [] });
const st = await load(STATE, { sent: {}, ref: null, lvl: null, seeded: false });
st.subs ||= {};

// Proves to the worker that the caller holds the VAPID private key (see fromBot in worker/index.js).
function botAuth({ publicKey, privateKey }) {
  const pub = Buffer.from(publicKey, "base64url"), ts = String(Date.now());
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: privateKey, x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
  return `Bot ${ts}.${sign("sha256", Buffer.from(ts), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
// The push service says this device is gone: forget it here and in the worker.
async function forget(ep) {
  delete st.subs[ep]; console.log("removed expired subscriber");
  if (PUSH_API) await fetch(`${PUSH_API}/subs`, { method: "DELETE", body: JSON.stringify({ endpoint: ep }) }).catch(() => {});
}

// ---------- Web Push (VAPID keys live only in the private Actions cache) ----------
let webpush = null;
try { webpush = (await import("web-push")).default; } catch { console.log("web-push not installed"); }
if (webpush) {
  if (!st.vapid) { st.vapid = webpush.generateVAPIDKeys(); console.log("Generated new VAPID keys"); }
  webpush.setVapidDetails(SITE || "https://github.com", st.vapid.publicKey, st.vapid.privateKey);
  if (PUSH_API) {
    try {
      const r = await fetch(`${PUSH_API}/subs`, { headers: { Authorization: botAuth(st.vapid) } });
      if (!r.ok) throw Error(`HTTP ${r.status}`);
      const { subs } = await r.json(), listed = {};
      for (const d of subs) if (d.sub?.endpoint && d.key === st.vapid.publicKey) listed[d.sub.endpoint] = { ...st.subs[d.sub.endpoint], sub: d.sub, prefs: d.prefs, at: d.at };
      st.subs = listed;
    } catch (e) { console.log("subscriber list failed, using the last one:", e.message); }
  }
  console.log(`web push subscribers: ${Object.keys(st.subs).length}`);
}
await writeFile(`${DATA}/config.json`, JSON.stringify({ ntfyTopic: TOPIC, pushApi: PUSH_API, vapidPublicKey: st.vapid?.publicKey || "" }));
const now = Date.now();

const fmt = (v, d = 2) => Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const hm = (ts) => new Date(ts).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hour12: false });
const vnDate = (ts) => new Date(ts).toLocaleDateString("en-CA", { timeZone: "Asia/Ho_Chi_Minh" });
const FLAG = { USD: "🇺🇸", EUR: "🇪🇺", GBP: "🇬🇧", JPY: "🇯🇵", CNY: "🇨🇳", CHF: "🇨🇭" };
const imp = (e) => String(e.impact || "").toLowerCase();
const relevant = (e) => (e.country === "USD" ? ["high", "medium"].includes(imp(e)) : ["EUR", "GBP", "JPY", "CNY", "CHF"].includes(e.country) && imp(e) === "high");

// Bell settings a device sends with its subscription (same names as SET in site/app.js).
// They arrive through a public topic, so only known keys and values are kept.
const DEFAULTS = { price: true, pricePct: 0.5, level: true, levelStep: 25, hilo: true, news: true, event: true, eventImp: "gold", lead60: true, lead15: true, handover: true, bias: true };
const CHOICES = { pricePct: [0.3, 0.5, 1], levelStep: [10, 25, 50], eventImp: ["high", "gold"] };
function readPrefs(raw) {
  const p = { ...DEFAULTS, ccy: {} };
  for (const k of Object.keys(DEFAULTS)) if (CHOICES[k] ? CHOICES[k].includes(raw?.[k]) : typeof raw?.[k] === "boolean") p[k] = raw[k];
  for (const c of Object.keys(FLAG)) p.ccy[c] = raw?.ccy?.[c] !== false;
  return p;
}

// Alerts for one recipient. s is that recipient's memory between runs. Memory also moves on while a bell
// is off, so switching it back on does not release a backlog.
function alertsFor(P, s) {
  const out = [];
  const once = (on, id, msg) => { if (s.sent[id]) return; s.sent[id] = now; if (on) out.push(msg); };

  // 1) Calendar: gold-relevant events, reminders at ≤60 min and ≤15 min (grouped by time).
  const groups = new Map();
  for (const e of cal.events || []) {
    if (!relevant(e) || !P.ccy[e.country] || (P.eventImp === "high" && imp(e) !== "high") || e.ts <= now || e.ts - now > 60 * 60e3) continue;
    if (!groups.has(e.ts)) groups.set(e.ts, []);
    groups.get(e.ts).push(e);
  }
  for (const [ts, list] of groups) {
    const mins = Math.round((ts - now) / 60e3), lead = mins <= 15 ? 15 : 60;
    const high = list.some((e) => imp(e) === "high");
    once(P.event && P[`lead${lead}`], `ev${lead}_${ts}`, {
      title: `${lead === 15 ? "⏰ " + mins + " phút nữa" : "📅 Sắp ra tin"} lúc ${hm(ts)}`,
      message: list.map((e) => `${FLAG[e.country] || ""} ${e.event} · DB ${e.estimate ?? "—"} · Trước ${e.prev ?? "—"}`).join("\n"),
      priority: lead === 15 && high ? 5 : high ? 4 : 3, tags: ["calendar"],
    });
  }

  // 1b) Session handover (Asia → Europe, London 08:00, ~14:00/15:00 VN): one heads-up a day if high-impact
  // gold news is due before 06:00 VN next morning.
  const londonHour = +new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(now);
  if (londonHour >= 8 && londonHour < 10) {
    const day = vnDate(now), end = Date.parse(`${day}T06:00:00+07:00`) + 864e5;
    const strong = (cal.events || []).filter((e) => relevant(e) && imp(e) === "high" && P.ccy[e.country] && e.ts > now && e.ts <= end);
    if (strong.length) once(P.handover, `handover_${day}`, {
      title: `🔔 Giao phiên Âu · tối nay có ${strong.length} tin mạnh`,
      message: strong.map((e) => `${hm(e.ts)} ${FLAG[e.country] || ""} ${e.event} · DB ${e.estimate ?? "—"} · Trước ${e.prev ?? "—"}`).join("\n"),
      priority: 4, tags: ["warning", "calendar"],
    });
  }

  // 2) Gold price: move since the last alert, round levels, new high / low of the day.
  const g = market.gold, p = g?.price;
  if (Number.isFinite(p)) {
    if (s.ref == null) s.ref = p;
    const mv = ((p - s.ref) / s.ref) * 100;
    if (Math.abs(mv) >= P.pricePct) {
      once(P.price, `px_${Math.round(now / 60e3)}`, { title: `💰 Vàng ${mv > 0 ? "tăng" : "giảm"} ${fmt(Math.abs(mv))}% → ${fmt(p)}`, message: `Từ ${fmt(s.ref)} ${mv > 0 ? "lên" : "xuống"} ${fmt(p)} USD/oz`, priority: 4, tags: [mv > 0 ? "chart_with_upwards_trend" : "chart_with_downwards_trend"] });
      s.ref = p;
    }
    const step = P.levelStep, lvl = Math.floor(p / step) * step;
    if (s.lvl != null && (s.step ?? 25) === step && lvl !== s.lvl) {
      const up = lvl > s.lvl, mark = up ? lvl : s.lvl;
      once(P.level, `lv_${mark}_${up ? "u" : "d"}_${new Date(now).toISOString().slice(0, 10)}`, { title: `💰 Vàng ${up ? "vượt lên trên" : "thủng xuống dưới"} ${fmt(mark, 0)}`, message: `Giá hiện tại ${fmt(p)} USD/oz`, priority: 3, tags: ["moneybag"] });
    }
    s.lvl = lvl; s.step = step;
    // At most one high and one low per hour: a trending day makes a new extreme on almost every run.
    const day = vnDate(now), hour = Math.floor(now / 3600e3);
    if (s.day === day) {
      if (p > s.hi + 0.5) once(P.hilo, `hi_${hour}`, { title: `💰 Vàng lập đỉnh mới trong ngày ${fmt(p)}`, message: `Vượt đỉnh trước đó ${fmt(s.hi)}`, priority: 3, tags: ["chart_with_upwards_trend"] });
      if (p < s.lo - 0.5) once(P.hilo, `lo_${hour}`, { title: `💰 Vàng thủng đáy trong ngày ${fmt(p)}`, message: `Dưới đáy trước đó ${fmt(s.lo)}`, priority: 3, tags: ["chart_with_downwards_trend"] });
    } else { s.day = day; s.hi = g.high ?? p; s.lo = g.low ?? p; }
    s.hi = Math.max(s.hi, p); s.lo = Math.min(s.lo, p);
  }

  // 3) New gold headlines (Vietnamese title), max 3 per run.
  let k = 0;
  for (const n of news.news || []) {
    if (!/\b(gold|xau|bullion)\b/i.test(n.headline_en || n.headline || "") || (n.datetime && now - n.datetime * 1000 >= 6 * 3600e3)) continue;
    const id = "nw_" + (n.url || n.headline_en || n.headline);
    if (s.sent[id]) continue;
    once(P.news && k++ < 3, id, { title: `📰 ${n.headline}`, message: `${n.source || ""}${n.summary ? " · " + n.summary.slice(0, 160) : ""}`, priority: 3, tags: ["newspaper"], click: n.url || SITE });
  }

  // 4) Bias change, same rules as the bulletin in the app.
  const { score, counted } = FPBias.factorRows(market, news.news);
  if (counted) {
    const v = FPBias.verdict(score, counted)[0];
    if (s.bias && s.bias !== v) once(P.bias, `bias_${now}`, { title: `🧭 Đánh giá đổi: ${s.bias} → ${v}`, message: "Theo DXY, lợi suất, đà giá và sắc thái tin.", priority: 3, tags: ["compass"] });
    s.bias = v;
  }
  for (const [id, t] of Object.entries(s.sent)) if (now - t > 3 * 864e5) delete s.sent[id];
  return out;
}

// A new device starts from the shared memory, so it gets news from now on rather than a backlog.
const shared = structuredClone({ sent: st.sent, ref: st.ref, lvl: st.lvl, step: st.step, day: st.day, hi: st.hi, lo: st.lo, bias: st.bias });
// The ntfy topic is shared by everyone, so it has no switches and keeps its original set of alerts.
const all = alertsFor({ ...readPrefs(), hilo: false, bias: false }, st);
const out = st.seeded ? all : [];

// One-time message so the person can confirm the subscription works.
if (!st.welcome) { out.unshift({ title: "✅ Forex Pulse đã kết nối", message: "Bạn sẽ nhận báo giá vàng, tin vàng và nhắc lịch kinh tế tại đây.", priority: 3, tags: ["bell"] }); st.welcome = now; }

for (const m of out.slice(0, 8)) {
  try {
    const r = await fetch(SERVER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ topic: TOPIC, click: SITE, ...m }) });
    console.log(r.status, m.title);
  } catch (e) { console.log("send failed", e.message); }
}
// Web Push: each device gets only the bells it has switched on.
let pushed = 0;
if (webpush) for (const [ep, v] of Object.entries(st.subs)) {
  v.mem ||= structuredClone(shared);
  const mine = alertsFor(readPrefs(v.prefs), v.mem);
  if (!st.seeded) continue;
  for (const m of mine.slice(0, 8)) {
    try { await webpush.sendNotification(v.sub, JSON.stringify({ title: m.title, body: m.message, url: m.click || SITE, tag: m.title.slice(0, 40) }), { TTL: 3600, urgency: m.priority >= 4 ? "high" : "normal" }); pushed++; }
    catch (e) { if ([404, 410].includes(e.statusCode)) { await forget(ep); break; } console.log("webpush failed", e.statusCode || e.message); }
  }
}
// Welcome push for each new browser subscriber
if (webpush) for (const [ep, v] of Object.entries(st.subs)) if (!v.welcomed) {
  v.welcomed = now;
  try { await webpush.sendNotification(v.sub, JSON.stringify({ title: "✅ Đã bật thông báo Forex Pulse", body: "Bạn sẽ nhận báo giá vàng, tin vàng và nhắc lịch kinh tế trên máy này.", url: SITE })); console.log("welcome push sent"); }
  catch (e) { if ([404, 410].includes(e.statusCode)) await forget(ep); console.log("welcome failed", e.statusCode || e.message); }
}
if (!st.seeded) console.log("First run: state seeded, nothing sent.");
st.seeded = true;
await writeFile(STATE, JSON.stringify(st));
console.log(`alerts sent: ntfy ${Math.min(out.length, 8)}, web push ${pushed}`);
