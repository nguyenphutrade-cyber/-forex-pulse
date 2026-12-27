// Fetches market data from free, key-less sources and writes JSON files for the static site.
// Runs on GitHub Actions every ~10 minutes. Node 20+, no dependencies.
import { writeFile, mkdir } from "node:fs/promises";
import { regime } from "./regime.mjs";

const OUT = process.argv[2] || "site/data";
const UA = { "User-Agent": "Mozilla/5.0 (compatible; forex-pulse/1.0; +https://github.com)" };

async function get(url, type = "json", tries = 2) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
      const r = await fetch(url, { headers: UA, signal: ctl.signal }); clearTimeout(t);
      if (!r.ok) throw Error(`HTTP ${r.status}`);
      return type === "json" ? await r.json() : await r.text();
    } catch (e) { err = e; await new Promise((s) => setTimeout(s, 1500)); }
  }
  throw Error(`${url.split("?")[0]}: ${err.message}`);
}

// ---------- Yahoo Finance chart (indices, futures, yields) ----------
async function chart(symbol, interval, range) {
  for (const host of ["query1", "query2"]) {
    try { return (await get(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`)).chart.result[0]; } catch (e) { if (host === "query2") throw e; }
  }
}
async function yahoo(symbol) {
  const r = await chart(symbol, "1d", "5d"), m = r.meta, q = r.indicators.quote[0];
  const closes = (q.close || []).map((v, i) => ({ v, t: r.timestamp[i] })).filter((x) => x.v != null);
  const price = m.regularMarketPrice ?? closes.at(-1)?.v;
  // previous session close = last daily close whose bar is before the current session
  const prev = closes.length >= 2 ? closes.at(-2).v : m.chartPreviousClose;
  return {
    price, prevClose: prev, changePct: prev ? ((price - prev) / prev) * 100 : null,
    high: m.regularMarketDayHigh ?? null, low: m.regularMarketDayLow ?? null,
    time: (m.regularMarketTime || 0) * 1000,
  };
}

// ---------- Gold spot ----------
async function gold() {
  const spot = await get("https://api.gold-api.com/price/XAU");
  let fut = null; try { fut = await yahoo("GC=F"); } catch { /* optional */ }
  const out = { price: spot.price, source: "gold-api.com (spot)", timestamp: Date.parse(spot.updatedAt) || Date.now(), prevClose: null, changePct: null, high: null, low: null };
  if (fut?.price) {
    // Futures trade at a premium to spot. Shift futures levels by the current basis to estimate spot levels.
    const basis = spot.price - fut.price;
    out.basis = basis;
    out.prevClose = fut.prevClose != null ? fut.prevClose + basis : null;
    out.high = fut.high != null ? Math.max(fut.high + basis, spot.price) : null;
    out.low = fut.low != null ? Math.min(fut.low + basis, spot.price) : null;
    out.changePct = out.prevClose ? ((spot.price - out.prevClose) / out.prevClose) * 100 : null;
    out.levelsNote = "Đỉnh/đáy ngày ước tính từ hợp đồng vàng tương lai (GC=F) đã trừ chênh lệch với giá spot.";
  }
  return out;
}

// ---------- Economic calendar (Forex Factory weekly feed) ----------
// Forex Factory sometimes rates key US releases "Low"; raise the ones that move gold.
const BOOST = [
  [/non-farm|unemployment rate|cpi|pce price|fomc|federal funds|fed chair|powell|gdp|retail sales|ism (manufacturing|services) pmi|ppi/i, "High"],
  [/unemployment claims|jolts|adp|housing starts|building permits|pending home sales|existing home sales|new home sales|philly fed|empire state|durable goods|consumer sentiment|consumer confidence|flash (manufacturing|services) pmi|core pce|import prices/i, "Medium"],
];
const RANK = { Low: 1, Medium: 2, High: 3 };
async function calendar() {
  const weeks = await Promise.allSettled([
    get("https://nfs.faireconomy.media/ff_calendar_thisweek.json"),
    get("https://nfs.faireconomy.media/ff_calendar_nextweek.json"),
  ]);
  if (weeks[0].status !== "fulfilled") throw weeks[0].reason;
  const raw = weeks.flatMap((w) => (w.status === "fulfilled" && Array.isArray(w.value) ? w.value : []));
  const seen = new Set();
  const events = raw
    .filter((e) => e.country && e.country !== "All" && e.impact !== "Holiday")
    .map((e) => {
      let impact = e.impact;
      if (e.country === "USD") for (const [re, lvl] of BOOST) if (re.test(e.title) && RANK[lvl] > (RANK[impact] || 0)) { impact = lvl; break; }
      return { event: e.title, country: e.country, impact, ffImpact: e.impact, estimate: e.forecast || null, prev: e.previous || null, actual: e.actual || null, ts: Date.parse(e.date) };
    })
    .filter((e) => Number.isFinite(e.ts) && !seen.has(e.ts + e.country + e.event) && seen.add(e.ts + e.country + e.event))
    .sort((a, b) => a.ts - b.ts);
  return { source: "Forex Factory", events };
}

// ---------- News (RSS, no key) ----------
const FEEDS = [
  ["Investing.com", "https://www.investing.com/rss/news_1.rss"],
  ["Investing.com Commodities", "https://www.investing.com/rss/news_11.rss"],
  ["ForexLive", "https://www.forexlive.com/feed/news"],
];
const decode = (s) => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const tag = (x, t) => (x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, "i")) || [])[1];
async function news() {
  const all = [], status = {};
  await Promise.all(FEEDS.map(async ([name, url]) => {
    try {
      const xml = await get(url, "text");
      const items = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
      for (const it of items.slice(0, 30)) {
        const headline = decode(tag(it, "title")); if (!headline) continue;
        const ts = Date.parse(decode(tag(it, "pubDate")) || decode(tag(it, "dc:date")));
        all.push({ headline, summary: decode(tag(it, "description")).slice(0, 300), source: name.replace(/ (Analysis|Commodities)$/, ""), url: decode(tag(it, "link")), datetime: Number.isFinite(ts) ? Math.floor(ts / 1000) : null });
      }
      status[name] = `ok (${items.length})`;
    } catch (e) { status[name] = e.message; }
  }));
  const seen = new Set(), oldest = Date.now() / 1000 - 7 * 86400;
  const list = all.filter((n) => !n.datetime || n.datetime >= oldest).filter((n) => { const k = n.headline.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (b.datetime || 0) - (a.datetime || 0)).slice(0, 60);
  return { news: list, providers: status };
}

// ---------- Translation EN → VI (Google Translate public endpoint, no key) ----------
// Reuses translations from the currently published news.json so each headline is translated once.
const SITE = process.env.SITE_URL || "";
async function translate(text) {
  const u = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=vi&dt=t&q=${encodeURIComponent(text)}`;
  const j = await get(u);
  return (j[0] || []).map((x) => x[0]).join("");
}
async function translateNews(list) {
  let prev = {};
  if (SITE) { try { const old = await get(`${SITE.replace(/\/$/, "")}/data/news.json?t=${Date.now()}`); for (const n of old.news || []) if (n.headline_en) prev[n.url || n.headline_en] = n; } catch { /* first deploy */ } }
  let done = 0, reused = 0, failed = 0;
  const queue = [...list];
  const worker = async () => {
    for (let n; (n = queue.shift()); ) {
      n.headline_en = n.headline; n.summary_en = n.summary;
      const old = prev[n.url || n.headline];
      if (old && old.headline_en === n.headline && old.headline !== old.headline_en) { n.headline = old.headline; n.summary = old.summary; reused++; continue; }
      try {
        const SEP = "\n|||\n";
        const out = await translate(n.summary ? `${n.headline}${SEP}${n.summary}` : n.headline);
        const [h, ...rest] = out.split(/\s*\|\|\|\s*/);
        if (h && h.trim()) { n.headline = h.trim(); if (n.summary) n.summary = rest.join(" ").trim() || n.summary; done++; }
      } catch { failed++; }
      await new Promise((r) => setTimeout(r, 150));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return `translated ${done}, reused ${reused}, failed ${failed}`;
}

// ---------- run ----------
const settle = async (fn) => { try { return { ok: true, v: await fn() }; } catch (e) { return { ok: false, e: e.message }; } };
const [g, d, y, c, n] = await Promise.all([settle(gold), settle(() => yahoo("DX-Y.NYB")), settle(() => yahoo("^TNX")), settle(calendar), settle(news)]);

const market = { fetchedAt: Date.now(), gold: g.ok ? g.v : null, dxy: null, yield10y: null, providers: {} };
market.providers.gold = g.ok ? "ok" : g.e;
if (g.ok && g.v.basis != null) { // without the basis, futures bands would not match spot prices
  const r = await settle(async () => regime(await chart("GC=F", "15m", "60d"), g.v.basis));
  if (r.ok) { market.regime = r.v.frames; market.volatility = r.v.vol; }
  market.providers.regime = !r.ok ? r.e : Object.keys(r.v.errors).length ? r.v.errors : "ok";
} else market.providers.regime = "thiếu giá GC=F hoặc giá spot";
if (d.ok) market.dxy = { ...d.v, source: "ICE DXY (Yahoo Finance)" }; market.providers.dxy = d.ok ? "ok" : d.e;
if (y.ok) {
  const k = y.v.price > 20 ? 10 : 1; // older Yahoo feeds quote ^TNX x10
  const v = y.v.price / k, p = y.v.prevClose != null ? y.v.prevClose / k : null;
  market.yield10y = { value: v, prev: p, changeBp: p != null ? Math.round((v - p) * 100) : null, date: new Date(y.v.time || Date.now()).toISOString().slice(0, 10), source: "CBOE ^TNX (Yahoo Finance)" };
}
market.providers.yield10y = y.ok ? "ok" : y.e;

if (n.ok && n.v.news.length) { try { n.v.providers.translate = await translateNews(n.v.news); } catch (e) { n.v.providers.translate = e.message; } }

await mkdir(OUT, { recursive: true });
await writeFile(`${OUT}/market.json`, JSON.stringify(market));
await writeFile(`${OUT}/calendar.json`, JSON.stringify(c.ok ? c.v : { error: c.e, events: [] }));
await writeFile(`${OUT}/news.json`, JSON.stringify(n.ok ? n.v : { error: n.e, news: [] }));
console.log(JSON.stringify({ market: market.providers, calendar: c.ok ? `${c.v.events.length} events` : c.e, news: n.ok ? n.v.providers : n.e }, null, 2));
if (!g.ok && !d.ok && !c.ok && !(n.ok && n.v.news.length)) process.exit(1);
