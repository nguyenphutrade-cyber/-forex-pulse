// Seconds candles for gold. Built from real trades of Binance's XAUUSDT perpetual (public feed, no key),
// because the free spot sources only publish a new price every 30 seconds.
(() => {
  const WS = 'wss://fstream.binance.com/market/ws/xauusdt@aggTrade', REST = 'https://fapi.binance.com/fapi/v1/aggTrades?symbol=XAUUSDT&limit=1000';
  const BASE = 5000, KEEP = 2 * 3600e3, BACKFILL = 40 * 60e3, MAX_PAGES = 8, ZMIN = 3, ZMAX = 28, AXIS = 58, FOOT = 20, H = 260;
  const box = $('secBox'), cv = $('secCv'), info = $('secInfo'), state = $('secState'), back = $('secBack');
  const css = getComputedStyle(document.documentElement), col = (n) => css.getPropertyValue(n).trim();
  const C = { up: col('--green'), down: col('--red'), grid: col('--line'), txt: col('--txt'), muted: col('--muted'), gold: col('--gold'), bg: col('--p') };
  const hms = (t) => new Date(t).toLocaleTimeString('vi-VN', { timeZone: TZ, hour12: false });
  let tf = Number(localStorage.getItem('fp_sec_tf')); if (![5, 15, 30, 60].includes(tf)) tf = 15;
  let STEP = Math.min(ZMAX, Math.max(ZMIN, Number(localStorage.getItem('fp_sec_zoom')) || 8)); // px per candle
  let bars = [], gaps = []; // 5s candles, plus the stretches we did not see from start to end
  let lastId = 0, lastPx = null, cut = 0, skew = 0;
  let ws = null, live = false, queue = null, lastMsg = 0, retryAt = 0, fails = 0, awaySince = 0;
  let off = 0, sel = null, dirty = true;

  // ---------- candles ----------
  function add(id, p, t) {
    if (id <= lastId) return; lastId = id; lastPx = p;
    if (t < cut) return; // the first candle after a gap would be missing its beginning
    const b = Math.floor(t / BASE) * BASE, x = bars.at(-1);
    if (x && b <= x.t) { x.h = Math.max(x.h, p); x.l = Math.min(x.l, p); x.c = p; } else bars.push({ t: b, o: p, h: p, l: p, c: p });
  }
  // Called when the next trade does not follow on from the last one we have.
  function gapBefore(t) {
    const old = bars.pop(); cut = Math.ceil(t / BASE) * BASE;
    gaps.push([old ? old.t : 0, cut]);
  }
  function candles() {
    const step = tf * 1000, out = [];
    for (const b of bars) {
      const t = Math.floor(b.t / step) * step, x = out.at(-1);
      if (x && x.t === t) { x.h = Math.max(x.h, b.h); x.l = Math.min(x.l, b.l); x.c = b.c; } else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c });
    }
    return out.filter((c) => !gaps.some(([a, z]) => a < c.t + step && z > c.t));
  }

  // ---------- feed ----------
  const page = async (from) => { const r = await fetch(REST + (from == null ? '' : '&fromId=' + from), { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw Error(r.status); return r.json(); };
  async function history() {
    const last = await page(); if (!last.length) return [];
    const first = last[0], span = Math.max(1, last.at(-1).T - first.T);
    const need = lastId ? (first.a - lastId - 1) / 1000 : (BACKFILL - span) / span;
    const n = Math.max(0, Math.min(MAX_PAGES - 1, Math.ceil(need)));
    const more = await Promise.all(Array.from({ length: n }, (_, i) => page(Math.max(0, first.a - 1000 * (i + 1)))));
    return [...more.reverse().flat(), ...last];
  }
  function connect() {
    const s = (ws = new WebSocket(WS)); queue = []; live = false; lastMsg = Date.now();
    s.onopen = async () => {
      let past = []; try { past = await history(); } catch { /* start from live trades only */ }
      if (ws !== s) return;
      const all = [...past, ...queue].filter((x) => x.a > lastId); queue = null;
      if (all.length && all[0].a !== lastId + 1) gapBefore(Number(all[0].T));
      for (const x of all) add(x.a, Number(x.p), x.T);
      live = true; fails = 0; dirty = true;
    };
    s.onmessage = (e) => {
      const x = JSON.parse(e.data); if (ws !== s || x.e !== 'aggTrade') return;
      lastMsg = Date.now(); skew = x.E - lastMsg;
      if (queue) return void queue.push(x);
      if (x.a > lastId + 1) gapBefore(x.T);
      add(x.a, Number(x.p), x.T); dirty = true;
    };
    s.onclose = () => { if (ws === s) drop(true); };
  }
  function drop(failed) {
    const s = ws; ws = null; live = false; queue = null; dirty = true; if (s) s.close();
    if (failed) retryAt = Date.now() + Math.min(30000, 2000 * 2 ** fails++);
  }
  // Only stream while the chart can be seen, to save the phone's battery and data.
  function tick() {
    const now = Date.now(), seen = !document.hidden && box.offsetParent !== null;
    if (seen) {
      awaySince = 0;
      if (ws && now - lastMsg > 60000) drop();
      if (!ws && now >= retryAt) connect();
      const old = now + skew - KEEP; while (bars.length && bars[0].t < old) bars.shift(); gaps = gaps.filter((g) => g[1] > old);
      dirty = true;
    } else if (ws) { awaySince ||= now; if (document.hidden || now - awaySince > 20000) drop(); }
  }

  // ---------- drawing ----------
  function niceStep(r) { const p = 10 ** Math.floor(Math.log10(r)), m = r / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }
  function draw() {
    requestAnimationFrame(draw);
    if (!dirty || box.offsetParent === null) return; dirty = false;
    const W = cv.clientWidth, dpr = devicePixelRatio || 1; if (!W) return;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    g.font = '10px system-ui,Arial'; g.textBaseline = 'middle';
    const step = tf * 1000, all = candles(), pw = W - AXIS, n = Math.floor(pw / STEP);
    const now = Math.floor(Math.max(Date.now() + skew, all.at(-1)?.t || 0) / step) * step;
    off = Math.max(0, Math.min(off, all.length ? Math.max(0, (now - all[0].t) / step - n + 4) : 0));
    const end = now - Math.round(off) * step, X = (t) => pw - ((end - t) / step + 0.5) * STEP - 2;
    const vis = all.filter((c) => c.t <= end && c.t > end - n * step);
    back.hidden = Math.round(off) === 0;
    state.className = 'live' + (live ? '' : ' off'); state.textContent = live ? '● TRỰC TIẾP' : fails > 1 ? '● MẤT KẾT NỐI' : '● ĐANG KẾT NỐI';
    if (!vis.length) {
      g.fillStyle = C.muted; g.textAlign = 'center';
      g.fillText(fails > 1 ? 'Không kết nối được nguồn giá, app đang tự thử lại.' : live ? 'Đang chờ nến đầu tiên…' : 'Đang tải nến…', W / 2, H / 2); info.textContent = '—'; return;
    }
    let lo = Math.min(...vis.map((c) => c.l)), hi = Math.max(...vis.map((c) => c.h));
    const pad = Math.max((hi - lo) * 0.08, 0.05); lo -= pad; hi += pad;
    const ph = H - FOOT, Y = (p) => 6 + ((hi - p) / (hi - lo)) * (ph - 12);
    // grid and axes
    g.lineWidth = 1; g.strokeStyle = C.grid; g.fillStyle = C.muted; g.textAlign = 'left';
    const ys = niceStep((hi - lo) / 5), yl = Y(lastPx);
    for (let p = Math.ceil(lo / ys) * ys; p <= hi; p += ys) {
      const y = Math.round(Y(p)) + 0.5; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(0, y); g.lineTo(pw, y); g.stroke(); g.globalAlpha = 1;
      if (off || Math.abs(y - yl) > 13) g.fillText(fmt(p), pw + 5, y);
    }
    g.textAlign = 'center';
    const every = step * [1, 2, 3, 4, 5, 10, 20, 30, 40].find((k) => k * STEP >= 72);
    for (let t = Math.floor(end / every) * every; t > end - n * step; t -= every) { const x = X(t); if (x > 24 && x < pw - 20) g.fillText(hms(t), x, H - 8); }
    // candles
    const bw = Math.max(2, Math.round(STEP * 0.75));
    for (const c of vis) {
      const x = X(c.t), up = c.c >= c.o; g.fillStyle = up ? C.up : C.down;
      g.fillRect(x - 0.5, Y(c.h), 1, Math.max(1, Y(c.l) - Y(c.h)));
      const top = Y(Math.max(c.o, c.c)), hgt = Math.max(1, Math.abs(Y(c.o) - Y(c.c)));
      g.fillRect(x - bw / 2, top, bw, hgt);
      if (up && hgt > 3 && bw > 3) { g.fillStyle = C.bg; g.fillRect(x - bw / 2 + 1, top + 1, bw - 2, hgt - 2); } // rising candles are hollow, so direction does not rest on red/green alone
    }
    // last price
    if (!off && yl > 0 && yl < ph) {
      g.strokeStyle = C.gold; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, yl); g.lineTo(pw, yl); g.stroke(); g.setLineDash([]);
      g.fillStyle = C.gold; g.fillRect(pw, yl - 8, AXIS, 16); g.fillStyle = '#17120a'; g.textAlign = 'left'; g.fillText(fmt(lastPx), pw + 5, yl);
    }
    // picked candle, or the newest one
    const pick = sel != null && vis.find((c) => c.t === sel), c = pick || vis.at(-1);
    if (pick) { const x = Math.round(X(c.t)) + 0.5; g.strokeStyle = C.muted; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, ph); g.stroke(); g.setLineDash([]); }
    info.innerHTML = `<span>Lúc <b>${hms(c.t)}</b></span> <span>Mở <b>${fmt(c.o)}</b></span> <span>Cao <b>${fmt(c.h)}</b></span> <span>Thấp <b>${fmt(c.l)}</b></span> <span>Đóng <b>${fmt(c.c)}</b></span>`;
    cv.setAttribute('aria-label', `Nến ${tf} giây, giá mới nhất ${fmt(lastPx)}`);
    const spot = S.market?.gold; $('secDiff').textContent = spot?.live ? ` Hiện lệch ${sign(lastPx - spot.price)} USD so với giá spot ở trên.` : '';
  }

  // ---------- controls: pinch, wheel or buttons to zoom, drag to look back, tap (or hover) to read a candle ----------
  const at = (e) => { const step = tf * 1000, now = Math.floor((Date.now() + skew) / step) * step, x = e.clientX - cv.getBoundingClientRect().left; return now - (Math.round(off) + Math.round((cv.clientWidth - AXIS - 2 - x) / STEP - 0.5)) * step; };
  const zoomOut = $('secOut'), zoomIn = $('secIn');
  function zoom(px) {
    STEP = Math.min(ZMAX, Math.max(ZMIN, px)); localStorage.setItem('fp_sec_zoom', STEP.toFixed(2)); dirty = true;
    zoomOut.disabled = STEP <= ZMIN; zoomIn.disabled = STEP >= ZMAX;
  }
  zoomOut.onclick = () => zoom(STEP / 1.4); zoomIn.onclick = () => zoom(STEP * 1.4); zoom(STEP);
  cv.addEventListener('wheel', (e) => { if (!e.ctrlKey) return; e.preventDefault(); zoom(STEP * Math.exp(-e.deltaY / 100)); }, { passive: false }); // trackpad pinch
  cv.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false }); // keep the page still while pinching
  const fingers = new Map(); let drag = null, pinch = null;
  const spread = () => { const [a, b] = [...fingers.values()]; return Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)); };
  cv.onpointerdown = (e) => {
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); cv.setPointerCapture(e.pointerId);
    if (fingers.size === 2) { pinch = { d: spread(), step: STEP }; drag = null; } else if (fingers.size === 1) drag = { x: e.clientX, off, moved: false };
  };
  cv.onpointermove = (e) => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) { if (fingers.size === 2) zoom((pinch.step * spread()) / pinch.d); }
    else if (drag) { const d = e.clientX - drag.x; if (Math.abs(d) > 6) drag.moved = true; if (drag.moved) { off = Math.max(0, drag.off + d / STEP); sel = null; } }
    else if (e.pointerType === 'mouse') sel = at(e);
    dirty = true;
  };
  const lift = (e) => { fingers.delete(e.pointerId); if (!fingers.size) pinch = null; drag = null; dirty = true; };
  cv.onpointerup = (e) => { if (drag && !drag.moved && e.pointerType !== 'mouse') { const t = at(e); sel = sel === t ? null : t; } lift(e); };
  cv.onpointercancel = lift;
  cv.onpointerleave = (e) => { if (e.pointerType === 'mouse') { sel = null; dirty = true; } };
  back.onclick = () => { off = 0; sel = null; dirty = true; };
  const chips = document.querySelectorAll('[data-sec]');
  const mark = () => chips.forEach((b) => { const on = Number(b.dataset.sec) === tf; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  chips.forEach((b) => (b.onclick = () => { tf = Number(b.dataset.sec); localStorage.setItem('fp_sec_tf', tf); off = 0; sel = null; dirty = true; mark(); }));
  mark(); addEventListener('resize', () => (dirty = true)); document.addEventListener('visibilitychange', tick);
  setInterval(tick, 1000); tick(); draw();
})();
