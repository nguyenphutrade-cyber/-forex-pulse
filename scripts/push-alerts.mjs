// Sends lock-screen alerts through ntfy (https://ntfy.sh) after each data refresh.
// Reads the freshly written site/data/*.json, keeps dedupe state in a JSON file that
// the workflow carries between runs with actions/cache. No API keys needed.
import { readFile, writeFile } from "node:fs/promises";

const DATA = process.argv[2] || "site/data";
const STATE = process.argv[3] || ".alert-state/state.json";
const TOPIC = process.env.NTFY_TOPIC;
const SERVER = (process.env.NTFY_SERVER || "https://ntfy.sh").replace(/\/$/, "");
const SITE = process.env.SITE_URL || "";
if (!TOPIC) { console.log("NTFY_TOPIC not set, skipping alerts"); process.exit(0); }

const load = async (f, d) => { try { return JSON.parse(await readFile(f, "utf8")); } catch { return d; } };
const market = await load(`${DATA}/market.json`, {});
const cal = await load(`${DATA}/calendar.json`, { events: [] });
const news = await load(`${DATA}/news.json`, { news: [] });
const st = await load(STATE, { sent: {}, ref: null, lvl: null, seeded: false });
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
}
for (const [id, t] of Object.entries(st.sent)) if (now - t > 3 * 864e5) delete st.sent[id];
if (!st.seeded) console.log("First run: state seeded, nothing sent.");
st.seeded = true;
await writeFile(STATE, JSON.stringify(st));
console.log(`alerts sent: ${st.seeded ? Math.min(out.length, 8) : 0}`);
