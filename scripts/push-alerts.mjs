// Sends lock-screen alerts through ntfy (https://ntfy.sh) after each data refresh.
// Reads the freshly written site/data/*.json, keeps dedupe state in a JSON file that
// the workflow carries between runs with actions/cache. No API keys needed.
import { readFile, writeFile } from "node:fs/promises";

const DATA = process.argv[2] || "site/data";
const STATE = process.argv[3] || ".alert-state/state.json";
const TOPIC = process.env.NTFY_TOPIC;
const SERVER = (process.env.NTFY_SERVER || "https://ntfy.sh").replace(/\/$/, "");
const SITE = process.env.SITE_URL || "";
const SUBS_TOPIC = process.env.SUBS_TOPIC; // where browsers drop their Web Push subscriptions
if (!TOPIC) { console.log("NTFY_TOPIC not set, skipping alerts"); process.exit(0); }

const load = async (f, d) => { try { return JSON.parse(await readFile(f, "utf8")); } catch { return d; } };
const market = await load(`${DATA}/market.json`, {});
const cal = await load(`${DATA}/calendar.json`, { events: [] });
const news = await load(`${DATA}/news.json`, { news: [] });
const st = await load(STATE, { sent: {}, ref: null, lvl: null, seeded: false });
st.subs ||= {};

// ---------- Web Push (VAPID keys live only in the private Actions cache) ----------
let webpush = null;
try { webpush = (await import("web-push")).default; } catch { console.log("web-push not installed"); }
if (webpush) {
  if (!st.vapid) { st.vapid = webpush.generateVAPIDKeys(); console.log("Generated new VAPID keys"); }
  webpush.setVapidDetails(SITE || "https://github.com", st.vapid.publicKey, st.vapid.privateKey);
  if (SUBS_TOPIC) {
    try {
      const r = await fetch(`${SERVER}/${SUBS_TOPIC}/json?poll=1&since=all`);
      for (const line of (await r.text()).split("\n")) {
        if (!line.trim()) continue;
        try { const m = JSON.parse(line); const d = JSON.parse(m.message); if (d.sub?.endpoint && d.key === st.vapid.publicKey) st.subs[d.sub.endpoint] = { sub: d.sub, at: m.time * 1000 }; } catch {}
      }
    } catch (e) { console.log("subs poll failed", e.message); }
  }
  console.log(`web push subscribers: ${Object.keys(st.subs).length}`);
}
await writeFile(`${DATA}/config.json`, JSON.stringify({ ntfyTopic: TOPIC, subsTopic: SUBS_TOPIC || "", vapidPublicKey: st.vapid?.publicKey || "" }));
const now = Date.now();
const out = [];

const fmt = (v, d = 2) => Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const hm = (ts) => new Date(ts).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hour12: false });
const FLAG = { USD: "🇺🇸", EUR: "🇪🇺", GBP: "🇬🇧", JPY: "🇯🇵", CNY: "🇨🇳", CHF: "🇨🇭" };
const once = (id, msg) => { if (st.sent[id]) return; st.sent[id] = now; if (st.seeded) out.push(msg); };

// 1) Calendar: gold-relevant events, reminders at ≤60 min and ≤15 min (grouped by time).
const imp = (e) => String(e.impact || "").toLowerCase();
const relevant = (e) => (e.country === "USD" ? ["high", "medium"].includes(imp(e)) : ["EUR", "GBP", "JPY", "CNY", "CHF"].includes(e.country) && imp(e) === "high");
const soon = (cal.events || []).filter((e) => relevant(e) && e.ts > now && e.ts - now <= 60 * 60e3);
const groups = new Map();
for (const e of soon) { const k = e.ts; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
for (const [ts, list] of groups) {
  const mins = Math.round((ts - now) / 60e3), lead = mins <= 15 ? 15 : 60;
  const high = list.some((e) => imp(e) === "high");
  once(`ev${lead}_${ts}`, {
    title: `${lead === 15 ? "⏰ " + mins + " phút nữa" : "📅 Sắp ra tin"} lúc ${hm(ts)}`,
    message: list.map((e) => `${FLAG[e.country] || ""} ${e.event} · DB ${e.estimate ?? "—"} · Trước ${e.prev ?? "—"}`).join("\n"),
    priority: lead === 15 && high ? 5 : high ? 4 : 3, tags: ["calendar"],
  });
}

// 1b) Session handover (Á → Âu, London 08:00, ~14:00/15:00 VN): if high-impact gold news is due
// between now and 06:00 VN next morning, send one heads-up per day.
const londonHour = +new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false }).format(now) % 24;
if (londonHour >= 8 && londonHour < 10) {
  const vnDay = new Date(now).toLocaleDateString("en-CA", { timeZone: "Asia/Ho_Chi_Minh" });
  const end = Date.parse(`${vnDay}T06:00:00+07:00`) + 864e5;
  const strong = (cal.events || []).filter((e) => relevant(e) && imp(e) === "high" && e.ts > now && e.ts <= end);
  if (strong.length) {
    once(`handover_${vnDay}`, {
      title: `🔔 Giao phiên Âu · tối nay có ${strong.length} tin mạnh`,
      message: strong.map((e) => `${hm(e.ts)} ${FLAG[e.country] || ""} ${e.event} · DB ${e.estimate ?? "—"} · Trước ${e.prev ?? "—"}`).join("\n"),
      priority: 4, tags: ["warning", "calendar"],
    });
  }
}

// 2) Gold price: ±0.5% from last alerted price, and crossing 25 USD levels.
const p = market.gold?.price;
if (Number.isFinite(p)) {
  if (st.ref == null) st.ref = p;
  const mv = ((p - st.ref) / st.ref) * 100;
  if (Math.abs(mv) >= 0.5) {
    once(`px_${Math.round(now / 60e3)}`, { title: `💰 Vàng ${mv > 0 ? "tăng" : "giảm"} ${fmt(Math.abs(mv))}% → ${fmt(p)}`, message: `Từ ${fmt(st.ref)} ${mv > 0 ? "lên" : "xuống"} ${fmt(p)} USD/oz`, priority: 4, tags: [mv > 0 ? "chart_with_upwards_trend" : "chart_with_downwards_trend"] });
    st.ref = p;
  }
  const lvl = Math.floor(p / 25) * 25;
  if (st.lvl != null && lvl !== st.lvl) {
    const up = lvl > st.lvl, mark = up ? lvl : st.lvl;
    once(`lv_${mark}_${up ? "u" : "d"}_${new Date(now).toISOString().slice(0, 10)}`, { title: `💰 Vàng ${up ? "vượt lên trên" : "thủng xuống dưới"} ${fmt(mark, 0)}`, message: `Giá hiện tại ${fmt(p)} USD/oz`, priority: 3, tags: ["moneybag"] });
  }
  st.lvl = lvl;
}

// 3) New gold headlines (Vietnamese title), max 3 per run.
const goldNews = (news.news || []).filter((n) => /\b(gold|xau|bullion)\b/i.test(n.headline_en || n.headline || "")).filter((n) => !n.datetime || now - n.datetime * 1000 < 6 * 3600e3);
let k = 0;
for (const n of goldNews) {
  const id = "nw_" + (n.url || n.headline_en || n.headline);
  if (st.sent[id]) continue;
  if (k++ >= 3) { st.sent[id] = now; continue; }
  once(id, { title: `📰 ${n.headline}`, message: `${n.source || ""}${n.summary ? " · " + n.summary.slice(0, 160) : ""}`, priority: 3, tags: ["newspaper"], click: n.url || SITE });
}

// One-time message so the person can confirm the subscription works.
if (!st.welcome) { out.unshift({ title: "✅ Forex Pulse đã kết nối", message: "Bạn sẽ nhận báo giá vàng, tin vàng và nhắc lịch kinh tế tại đây.", priority: 3, tags: ["bell"] }); st.welcome = now; }

// Send, then prune state older than 3 days.
for (const m of out.slice(0, 8)) {
  try {
    const r = await fetch(SERVER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ topic: TOPIC, click: SITE, ...m }) });
    console.log(r.status, m.title);
  } catch (e) { console.log("send failed", e.message); }
  if (webpush) for (const [ep, { sub }] of Object.entries(st.subs)) {
    try { await webpush.sendNotification(sub, JSON.stringify({ title: m.title, body: m.message, url: m.click || SITE, tag: m.title.slice(0, 40) }), { TTL: 3600, urgency: m.priority >= 4 ? "high" : "normal" }); }
    catch (e) { if ([404, 410].includes(e.statusCode)) { delete st.subs[ep]; console.log("removed expired subscriber"); } else console.log("webpush failed", e.statusCode || e.message); }
  }
}
// Welcome push for each new browser subscriber
if (webpush) for (const [ep, v] of Object.entries(st.subs)) if (!v.welcomed) {
  v.welcomed = now;
  try { await webpush.sendNotification(v.sub, JSON.stringify({ title: "✅ Đã bật thông báo Forex Pulse", body: "Bạn sẽ nhận báo giá vàng, tin vàng và nhắc lịch kinh tế trên máy này.", url: SITE })); console.log("welcome push sent"); }
  catch (e) { if ([404, 410].includes(e.statusCode)) delete st.subs[ep]; console.log("welcome failed", e.statusCode || e.message); }
}
for (const [id, t] of Object.entries(st.sent)) if (now - t > 3 * 864e5) delete st.sent[id];
if (!st.seeded) console.log("First run: state seeded, nothing sent.");
st.seeded = true;
await writeFile(STATE, JSON.stringify(st));
console.log(`alerts sent: ${st.seeded ? Math.min(out.length, 8) : 0}`);
