// Forex Pulse — client. Reads data/*.json (built by GitHub Actions) and builds a rule-based XAUUSD bulletin.
const $ = (id) => document.getElementById(id);
const TZ = 'Asia/Ho_Chi_Minh';
const S = { market: null, dxy: null, news: [], calendar: [], calSource: '' };
let filter = 'all';

// ---------- helpers ----------
const fmt = (v, d = 2) => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—'; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (s) => { try { const u = new URL(s); return ['http:', 'https:'].includes(u.protocol) ? u.href : '#'; } catch { return '#'; } };
const hm = (ts) => new Date(ts).toLocaleTimeString('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const vnDate = (ts) => new Date(ts).toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD
const vnLong = (ts) => {
  const d = new Date(ts), wd = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  const day = new Date(d.toLocaleString('en-US', { timeZone: TZ })).getDay();
  return `${wd[day]}, ${d.toLocaleDateString('vi-VN', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' })} – ${hm(ts)} (giờ Việt Nam)`;
};
const impactClass = (s) => { s = String(s || '').toLowerCase(); return s.includes('high') || s === '3' ? 'high' : s.includes('medium') || s === '2' ? 'medium' : 'low'; };
const en = (n) => `${n.headline_en || n.headline || ''} ${n.summary_en || n.summary || ''}`;
const sign = (n, d = 2) => (n >= 0 ? '+' : '') + fmt(n, d);
async function api(path) { const r = await fetch(path, path.startsWith('data/') ? { cache: 'no-cache' } : {}); const j = await r.json(); if (!r.ok) throw Error(j.error || 'API error'); return j; }

function clock() { $('clock').textContent = new Date().toLocaleTimeString('vi-VN', { timeZone: TZ, hour12: false }); }
clock(); setInterval(clock, 1000);

// ---------- event playbook: how a US release usually moves USD, and so gold ----------
// dir = +1: actual above forecast is USD-positive (gold-negative). dir = -1: inverted (e.g. jobless claims).
const PLAYBOOK = [
  [/unemployment claims|jobless claims/i, -1, 'Đơn trợ cấp thất nghiệp'],
  [/unemployment rate/i, -1, 'Tỷ lệ thất nghiệp'],
  [/non-farm|nonfarm|nfp/i, 1, 'Bảng lương phi nông nghiệp'],
  [/adp/i, 1, 'Việc làm ADP'],
  [/cpi|consumer price/i, 1, 'Lạm phát CPI'],
  [/ppi|producer price/i, 1, 'Giá sản xuất PPI'],
  [/pce/i, 1, 'Lạm phát PCE'],
  [/retail sales/i, 1, 'Doanh số bán lẻ'],
  [/gdp/i, 1, 'GDP'],
  [/ism|pmi/i, 1, 'Chỉ số PMI/ISM'],
  [/philly|philadelphia|empire state/i, 1, 'Chỉ số sản xuất khu vực'],
  [/building permits|housing starts|home sales/i, 1, 'Dữ liệu nhà ở'],
  [/durable goods/i, 1, 'Đơn hàng lâu bền'],
  [/consumer sentiment|consumer confidence/i, 1, 'Niềm tin tiêu dùng'],
  [/jolts|job openings/i, 1, 'Việc làm JOLTS'],
  [/federal funds|fomc|fed chair|powell|fed .*speaks/i, 0, 'Fed / FOMC'],
];
const playbook = (name) => PLAYBOOK.find(([re]) => re.test(name || ''));

// ---------- analysis ----------
function factorRows() {
  const g = S.market?.gold, y = S.market?.yield10y, d = S.dxy?.dxy;
  const rows = []; let score = 0, counted = 0;
  if (d && Number.isFinite(d.changePct)) {
    const c = d.changePct, s = c > 0.15 ? -1 : c < -0.15 ? 1 : 0; score += s; counted++;
    rows.push(['DXY ' + fmt(d.price, 2) + ` (${sign(c)}%)`, s < 0 ? 'USD tăng' : s > 0 ? 'USD giảm' : 'USD đi ngang', s]);
  } else rows.push(['DXY', 'Chưa có dữ liệu', null]);
  if (y && Number.isFinite(y.changeBp)) {
    const b = y.changeBp, s = b >= 3 ? -1 : b <= -3 ? 1 : 0; score += s; counted++;
    rows.push([`Lợi suất Mỹ 10 năm ${fmt(y.value, 2)}% (${b >= 0 ? '+' : ''}${b} bp)`, s < 0 ? 'Lợi suất tăng' : s > 0 ? 'Lợi suất giảm' : 'Ít thay đổi', s]);
  } else rows.push(['Lợi suất Mỹ 10 năm', 'Chưa có dữ liệu', null]);
  if (g && Number.isFinite(g.changePct)) {
    const c = g.changePct, s = c <= -0.5 ? -1 : c >= 0.5 ? 1 : 0; score += s; counted++;
    rows.push([`Đà giá vàng (${sign(c)}% so với đóng cửa trước)`, s < 0 ? 'Áp lực bán' : s > 0 ? 'Lực mua' : 'Tích lũy', s]);
  } else rows.push(['Đà giá vàng', 'Chưa có dữ liệu', null]);
  const t = newsTone();
  if (t.total) {
    const s = t.score <= -2 ? -1 : t.score >= 2 ? 1 : 0; score += s; counted++;
    rows.push([`Sắc thái tin tức (${t.hawk} tin USD/lợi suất mạnh · ${t.dove} tin hỗ trợ vàng)`, s < 0 ? 'Nghiêng diều hâu' : s > 0 ? 'Nghiêng bồ câu' : 'Trung tính', s]);
  }
  return { rows, score, counted };
}

function newsTone() {
  const hawk = /(rate hike|hawkish|hike rates|dollar (rises|gains|strengthens|jumps)|yields? (rise|climb|jump|surge)|strong (jobs|data)|hot inflation|gold (falls|drops|slides|slumps|retreats))/i;
  const dove = /(rate cut|dovish|cut rates|dollar (falls|slips|weakens|drops)|yields? (fall|drop|slide|ease)|weak (jobs|data)|safe.haven|gold (rises|gains|climbs|jumps|rallies))/i;
  let h = 0, d = 0;
  for (const n of S.news.slice(0, 40)) { const t = en(n); if (hawk.test(t)) h++; if (dove.test(t)) d++; }
  return { hawk: h, dove: d, total: h + d, score: d - h };
}

function verdict(score, counted) {
  if (!counted) return ['CHƯA ĐỦ DỮ LIỆU', 'neu'];
  if (score <= -2) return ['BẤT LỢI CHO VÀNG', 'bear'];
  if (score === -1) return ['NGHIÊNG GIẢM', 'bear'];
  if (score === 0) return ['TRUNG TÍNH / HAI CHIỀU', 'neu'];
  if (score === 1) return ['NGHIÊNG TĂNG', 'bull'];
  return ['THUẬN LỢI CHO VÀNG', 'bull'];
}

function levels() {
  const g = S.market?.gold; if (!g?.price) return [];
  const out = [];
  if (g.low) out.push(['Hỗ trợ trong phiên (đáy ngày)', g.low]);
  if (g.high) out.push(['Kháng cự trong phiên (đỉnh ngày)', g.high]);
  if (g.prevClose) out.push(['Giá đóng cửa phiên trước', g.prevClose]);
  const step = 10, below = Math.floor(g.price / step) * step, above = below + step;
  out.push(['Mốc tròn gần nhất bên dưới', below], ['Mốc tròn gần nhất bên trên', above]);
  return out;
}

function todaysEvents() {
  const today = vnDate(Date.now());
  return S.calendar.filter((e) => vnDate(e.ts) === today && goldRelevant(e));
}

function headlines() {
  return S.news.filter((n) => /gold|xau|bullion|fed|dollar|treasury|yield|inflation|powell/i.test(en(n))).slice(0, 4);
}

function buildBrief() {
  const now = Date.now(), g = S.market?.gold, d = S.dxy?.dxy, y = S.market?.yield10y;
  const { rows, score, counted } = factorRows();
  const [vText, vCls] = verdict(score, counted); S.verdict = vText;
  const ev = todaysEvents(), hl = headlines(), lv = levels();
  const highEv = ev.filter((e) => impactClass(e.impact) === 'high');
  const evTimes = [...new Set(highEv.map((e) => hm(e.ts)))];

  // --- HTML ---
  const tone = (s) => (s == null ? '' : s < 0 ? '<span class="neg">🔴 Bất lợi</span>' : s > 0 ? '<span class="pos">🟢 Hỗ trợ</span>' : '<span class="mid">🟠 Trung tính</span>');
  let h = `<div class="sub">${esc(vnLong(now))}</div>`;
  h += `<h3>1. Tổng quan thị trường</h3><ul>`;
  h += `<li>XAUUSD: <b>${g?.price ? fmt(g.price, 2) : '—'}</b> USD/oz${g?.changePct != null ? ` (${sign(g.changePct)}%)` : ''}${g?.low ? ` · Biên ngày ${fmt(g.low, 2)} – ${fmt(g.high, 2)}` : ''}</li>`;
  h += `<li>DXY: <b>${d ? fmt(d.price, 2) : '—'}</b>${d?.changePct != null ? ` (${sign(d.changePct)}%)` : ''}</li>`;
  h += `<li>Lợi suất Mỹ 10 năm: <b>${y ? fmt(y.value, 2) + '%' : '—'}</b>${y?.changeBp != null ? ` (${y.changeBp >= 0 ? '+' : ''}${y.changeBp} bp so với phiên trước)` : ''}</li>`;
  h += `</ul>`;
  if (hl.length) h += `<h3>Tin nổi bật</h3><ul>${hl.map((n) => `<li>${esc(n.headline)} <span class="source">· ${esc(n.source || '')}${n.url ? ` · <a target="_blank" rel="noopener" href="${safeUrl(n.url)}">nguồn ↗</a>` : ''}</span></li>`).join('')}</ul>`;

  h += `<h3>2. Phân tích tác động đến XAUUSD</h3><table class="f"><tr><th>Yếu tố</th><th>Trạng thái</th><th>Tác động lên vàng</th></tr>${rows.map(([a, b, s]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td><td>${tone(s)}</td></tr>`).join('')}</table>`;
  const usEv = ev.filter((e) => e.country === 'USD'), cb = ev.filter((e) => e.country !== 'USD' && impactClass(e.impact) === 'high');
  const pbs = [...new Map(usEv.map((e) => [playbook(e.event)?.[2], playbook(e.event)]).filter(([k]) => k)).values()];
  if (cb.length) { const ccy = [...new Set(cb.map((e) => e.country))]; h += `<ul><li>${ccy.map((c) => flag(c) + ' ' + c).join(', ')}: kết quả diều hâu / số liệu mạnh → đồng ${ccy.join(', ')} tăng → DXY giảm → <span class="pos">hỗ trợ</span> vàng; ngược lại → DXY tăng → <span class="neg">bất lợi</span>.</li></ul>`; }
  if (pbs.length) h += `<ul>${pbs.map(([, dir, name]) => dir === 0 ? `<li>${esc(name)}: giọng điệu diều hâu → bất lợi cho vàng; ôn hòa → hỗ trợ vàng.</li>` : dir > 0 ? `<li>${esc(name)} cao hơn dự báo → USD mạnh → <span class="neg">bất lợi</span>; thấp hơn → <span class="pos">hỗ trợ</span> vàng.</li>` : `<li>${esc(name)} thấp hơn dự báo → USD mạnh → <span class="neg">bất lợi</span>; cao hơn → <span class="pos">hỗ trợ</span> vàng.</li>`).join('')}</ul>`;

  const evNote = evTimes.length ? ` sau dữ liệu lúc ${evTimes.join(', ')}` : '';
  h += `<h3>3. Kịch bản giao dịch vàng</h3><ul>
    <li><b>Kịch bản giảm:</b> USD và lợi suất tiếp tục tăng${evNote}, vàng khó phục hồi${lv[0] ? `; theo dõi phản ứng tại ${fmt(lv[0][1], 2)}` : ''}.</li>
    <li><b>Kịch bản hồi phục:</b> Dữ liệu Mỹ yếu hơn dự báo, USD suy yếu và lợi suất giảm${lv[1] ? `; vùng cản ${fmt(lv[1][1], 2)}` : ''}.</li>
    <li><b>Kịch bản nhiễu:</b> Dữ liệu trái chiều, vàng biến động hai chiều; tránh vào lệnh sát giờ tin.</li></ul>`;
  h += `<div class="signal"><span class="dot"></span><div><strong>EA ADX + Bollinger</strong><div class="sub">Giữ nguyên nguyên tắc xác nhận ADX tăng trên nến đã đóng (ADX[1] &gt; ADX[2] &gt; ADX[3]); không vào lệnh chỉ vì ADX vẫn trên 25 nhưng đang giảm.</div></div></div>`;

  h += `<h3>4. Đánh giá nhanh</h3><div class="verdict ${vCls}">Xu hướng nền ngắn hạn: ${vText}</div>`;
  if (lv.length) h += `<ul>${lv.map(([k, v]) => `<li>${esc(k)}: ${fmt(v, 2)}</li>`).join('')}</ul>`;
  h += `<div class="sub">Đánh giá dựa trên quy tắc cố định (DXY, lợi suất, đà giá, sắc thái tin). Kiểm tra lại giá trực tiếp trên MT5 trước khi sử dụng. Không phải khuyến nghị đầu tư.</div>`;
  $('brief').innerHTML = h;

  // --- plain text for copy / Telegram / Zalo ---
  const L = [];
  L.push('FOREX PULSE – BẢN TIN THỊ TRƯỜNG', vnLong(now), '');
  L.push('1. Tổng quan');
  L.push(`- XAUUSD: ${g?.price ? fmt(g.price, 2) : '—'} USD/oz${g?.changePct != null ? ` (${sign(g.changePct)}%)` : ''}`);
  L.push(`- DXY: ${d ? fmt(d.price, 2) : '—'}${d?.changePct != null ? ` (${sign(d.changePct)}%)` : ''}`);
  L.push(`- US10Y: ${y ? fmt(y.value, 2) + '%' : '—'}${y?.changeBp != null ? ` (${y.changeBp >= 0 ? '+' : ''}${y.changeBp} bp)` : ''}`);
  hl.forEach((n) => L.push(`- ${n.headline} (${n.source || ''})`));
  L.push('', '2. Lịch kinh tế hôm nay (giờ VN)');
  ev.length ? ev.forEach((e) => L.push(`${hm(e.ts)}  ${flag(e.country)} ${e.event}  ${impactClass(e.impact) === 'high' ? '🔴 Cao' : '🟠 Trung bình'}`)) : L.push('Không có sự kiện quan trọng.');
  L.push('', '3. Tác động đến XAUUSD');
  rows.forEach(([a, b, s]) => L.push(`- ${a}: ${b} → ${s == null ? '—' : s < 0 ? '🔴 Bất lợi' : s > 0 ? '🟢 Hỗ trợ' : '🟠 Trung tính'}`));
  L.push('', '4. Kịch bản', `- Giảm: USD và lợi suất tiếp tục tăng${evNote}.`, '- Hồi phục: dữ liệu Mỹ yếu, USD và lợi suất giảm.', '- Nhiễu: dữ liệu trái chiều, biến động hai chiều.');
  L.push('EA ADX + Bollinger: chỉ xác nhận ADX tăng trên nến đã đóng.');
  L.push('', `5. Đánh giá nhanh: ${vText}`);
  lv.forEach(([k, v]) => L.push(`- ${k}: ${fmt(v, 2)}`));
  L.push('', 'Lưu ý: Bản tin tự động, không phải khuyến nghị đầu tư. Kiểm tra giá trên MT5.');
  S.briefText = L.join('\n');
}

// ---------- renderers ----------
function renderMarket() {
  const g = S.market?.gold, y = S.market?.yield10y, d = S.dxy?.dxy;
  if (g?.price) {
    $('gold').textContent = fmt(g.price, 2);
    $('goldchg').textContent = g.changePct != null ? `${g.changePct >= 0 ? '▲' : '▼'} ${fmt(Math.abs(g.changePct), 2)}%` : 'Giá spot';
    $('goldchg').className = 'change ' + (g.changePct >= 0 ? 'up' : 'down');
  } else if (S.market?.providers?.gold) $('goldchg').textContent = 'Lỗi nguồn giá';
  if (d?.price) {
    $('dxy').textContent = fmt(d.price, 2);
    $('dxychg').textContent = (d.changePct != null ? `${d.changePct >= 0 ? '▲' : '▼'} ${fmt(Math.abs(d.changePct), 2)}% · ` : '') + 'ICE DXY';
    $('dxychg').className = 'change ' + (d.changePct >= 0 ? 'up' : 'down');
  }
  if (y?.value) {
    $('yield').textContent = fmt(y.value, 2) + '%';
    $('yieldchg').textContent = (y.changeBp != null ? `${y.changeBp >= 0 ? '+' : ''}${y.changeBp} bp · ` : '') + 'CBOE ^TNX';
  }
}

// ---------- sideway / trend filter (computed by scripts/regime.mjs on closed candles) ----------
function regimeLabel(f) {
  const up = f.dir === 'up', d = up ? 'TĂNG' : 'GIẢM', arrow = up ? '▲' : '▼';
  if (f.state === 'trend') return { text: `${arrow} TREND ${d}`, cls: up ? 'bull' : 'bear', chip: up ? 'low' : 'high', hint: `ADX trên 25 và đang tăng: ưu tiên thuận chiều ${d.toLowerCase()}, tránh bắt đỉnh/đáy.` };
  if (f.state === 'forming') return { text: `${arrow} CHỚM TREND ${d}`, cls: 'neu', chip: 'medium', hint: 'ADX từ 20 đến 25 và đang tăng: trend có thể đang hình thành, chờ ADX vượt 25.' };
  if (f.state === 'fading') return { text: `${arrow} TREND ${d} CHỮNG LẠI`, cls: 'neu', chip: 'medium', hint: 'ADX còn trên 25 nhưng không tăng liên tiếp: chưa đủ điều kiện vào lệnh theo trend.' };
  return { text: '↔ SIDEWAY', cls: 'neu', chip: 'medium', hint: 'ADX yếu: giá dễ dao động trong dải Bollinger, tránh vào lệnh theo trend.' };
}
function renderRegime() {
  const r = S.market?.regime || {}, tfs = ['M15', 'H1', 'H4'].filter((t) => r[t]);
  if (!tfs.length) { $('regime').innerHTML = '<div class="empty">Chưa lấy được dữ liệu nến.</div>'; return; }
  const main = r.H1 && regimeLabel(r.H1);
  const agree = r.H1?.state === 'trend' && r.H4 ? (r.H4.state === 'sideway' ? ' H4 đang sideway nên trend H1 kém chắc chắn.' : r.H4.dir === r.H1.dir ? ' H4 cùng chiều.' : ' H4 ngược chiều, cần thận trọng.') : '';
  $('regime').innerHTML = (main ? `<div class="verdict ${main.cls}">H1: ${main.text}</div><div class="sub" style="margin-bottom:10px">${main.hint}${agree}</div>` : '') + tfs.map((t) => {
    const f = r[t], l = regimeLabel(f), at = new Date(f.closedAt).toLocaleString('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
    return `<div class="rg"><div class="rgh"><b>${t}</b><span class="impact ${l.chip}">${l.text}</span></div>
      <div class="sub">ADX <b>${[...f.adx].reverse().map((v) => fmt(v, 1)).join(' → ')}</b> · +DI ${fmt(f.plusDI, 1)} / −DI ${fmt(f.minusDI, 1)}</div>
      <div class="sub">Bollinger <b>${fmt(f.bb.low, 1)} – ${fmt(f.bb.up, 1)}</b> · giữa ${fmt(f.bb.mid, 1)}${f.squeeze ? ' · <span class="mid">đang co hẹp, dễ bứt phá</span>' : ''}</div>
      <div class="source">Nến đóng lúc ${at}</div></div>`;
  }).join('') + '<div class="source">Tính từ nến vàng tương lai GC=F, đã quy về giá spot, nên có thể lệch nhẹ so với MT5. Không phải tín hiệu lệnh.</div>';
}

// ---------- expected volatility, next 24h: recent range + usual range by hour + calendar ----------
const nyParts = (ts) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(ts).map((p) => [p.type, p.value]));
const goldOpen = ({ weekday: w, hour }) => { const h = +hour; return h !== 17 && w !== 'Sat' && !(w === 'Fri' && h > 17) && !(w === 'Sun' && h < 18); };
function renderVol() {
  const v = S.market?.volatility;
  if (!v) { $('vol').innerHTML = '<div class="empty">Chưa lấy được dữ liệu nến.</div>'; return; }
  const now = Date.now(), H = 3600e3, end = now + 24 * H;
  const ev = S.calendar.filter((e) => goldRelevant(e) && e.ts > now && e.ts <= end), high = ev.filter((e) => impactClass(e.impact) === 'high');
  const base = v.ratio > 1.2 ? 2 : v.ratio < 0.8 ? 0 : 1, lv = Math.min(2, base + (high.length ? 1 : 0));
  const [name, cls] = [['THẤP', 'bull'], ['VỪA', 'neu'], ['CAO', 'bear']][lv];
  const pct = Math.round(Math.abs(v.ratio - 1) * 100);
  const start = Math.floor(now / H) * H;
  const top = Array.from({ length: 24 }, (_, i) => start + i * H).map((ts) => ({ ts, ny: nyParts(ts) }))
    .filter((x) => goldOpen(x.ny) && v.hours[+x.ny.hour] != null).map((x) => ({ ts: x.ts, r: v.hours[+x.ny.hour] }))
    .sort((a, b) => b.r - a.r).slice(0, 3).sort((a, b) => a.ts - b.ts);
  const serverDay = new Date(now + 7 * H).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const used = v.today.day === serverDay ? `<li>Phiên hôm nay đã chạy <b>${fmt(v.today.range, 0)} USD</b>, bằng ${Math.round((v.today.range / v.day.mid) * 100)}% biên độ ngày thường.</li>` : '';
  const evText = !S.calendar.length ? 'Chưa tải được lịch tin.' : ev.length ? `${ev.length} tin ảnh hưởng vàng, ${high.length} tin mức Cao: ${(high.length ? high : ev).slice(0, 4).map((e) => `${hm(e.ts)} ${flag(e.country)} ${esc(e.event)}`).join('; ')}.` : 'Không có tin ảnh hưởng vàng.';
  $('vol').innerHTML = `<div class="verdict ${cls}">Dự kiến biến động: ${name}</div><div class="brief"><ul>
    <li>24 giờ giao dịch gần nhất: ${pct < 5 ? 'biên độ <b>ngang mức thường</b>' : `biên độ <b>${v.ratio > 1 ? 'cao' : 'thấp'} hơn thường ${pct}%</b>`}.</li>
    <li>Một ngày thường chạy khoảng <b>${fmt(v.day.mid, 0)} USD</b> (một nửa số ngày nằm trong ${fmt(v.day.low, 0)}–${fmt(v.day.high, 0)} USD).</li>${used}
    ${top.length ? `<li>Giờ hay chạy mạnh nhất sắp tới: ${top.map((x) => `<b>${hm(x.ts)}</b> (~${fmt(x.r, 0)} USD/giờ)`).join(', ')}.</li>` : '<li>Thị trường vàng nghỉ trong 24 giờ tới.</li>'}
    <li>${evText}</li></ul></div><div class="source">Ước tính từ biên độ nến GC=F đã qua và lịch tin, chỉ nói mức độ, không dự báo chiều giá.</div>`;
}

function renderNews() {
  const list = S.news.filter(goldNews).filter((n) => filter === 'all' || (filter === 'gold' ? /gold|xau|bullion/i : /fed|dollar|usd|treasury|yield|inflation|rate/i).test(en(n)));
  $('news').innerHTML = list.length ? list.slice(0, 20).map((n) => `<div class="item"><div><strong>${esc(n.headline || 'Tin thị trường')}</strong><p>${esc(n.summary || '')}</p>${n.headline_en && n.headline_en !== n.headline ? `<div class="source">🇬🇧 ${esc(n.headline_en)}</div>` : ''}<div class="source">${esc(n.source || 'Nguồn')} · ${n.datetime ? new Date(n.datetime * 1000).toLocaleString('vi-VN', { timeZone: TZ }) : ''} ${n.url ? `· <a target="_blank" rel="noopener" href="${safeUrl(n.url)}">Đọc nguồn ↗</a>` : ''}</div></div><span class="impact medium">TIN MỚI</span></div>`).join('') : '<div class="empty">Chưa có tin ảnh hưởng tới vàng.</div>';
  const hidN = S.news.length - S.news.filter(goldNews).length; if (hidN > 0) $('news').innerHTML += `<div class="source">Đã ẩn ${hidN} tin không liên quan tới vàng.</div>`;
}

// ---------- economic calendar (TradingView-style) ----------
const FLAG = { USD: '🇺🇸', EUR: '🇪🇺', GBP: '🇬🇧', JPY: '🇯🇵', CNY: '🇨🇳', CAD: '🇨🇦', AUD: '🇦🇺', CHF: '🇨🇭', NZD: '🇳🇿' };
const flag = (c) => FLAG[c] || '🌐';
const bars = (imp) => { const c = impactClass(imp); return `<span class="bars l${c === 'high' ? 3 : c === 'medium' ? 2 : 1}" title="${c === 'high' ? 'Quan trọng cao' : c === 'medium' ? 'Trung bình' : 'Thấp'}"><i></i><i></i><i></i></span>`; };
// "Important" = High anywhere, or Medium for USD (gold is priced in USD).
const isImportant = (e) => impactClass(e.impact) === 'high' || (e.country === 'USD' && impactClass(e.impact) === 'medium');
// Gold-relevant: important USD releases, plus high-impact events of the big economies that move DXY / gold demand.
const GOLD_CCY = ['EUR', 'GBP', 'JPY', 'CNY', 'CHF'];
const goldRelevant = (e) => (e.country === 'USD' ? isImportant(e) : GOLD_CCY.includes(e.country) && impactClass(e.impact) === 'high');
let calImp = 'imp', calDay = 0, calCcy = 'ALL';
function nextEvent(list) { const now = Date.now(); return list.find((e) => e.ts > now); }
function renderCalendar() {
  const now = Date.now();
  const urgent = S.calendar.filter((e) => e.ts >= now - 5 * 60000 && e.ts <= now + 60 * 60000 && goldRelevant(e));
  $('upcoming').textContent = urgent.length;
  const ccys = ['ALL', ...Object.keys(FLAG).filter((c) => S.calendar.some((e) => e.country === c))];
  $('ccy').innerHTML = ccys.map((c) => `<button class="chip ${c === calCcy ? 'on' : ''}" data-cc="${c}">${c === 'ALL' ? '🌐 Tất cả nước' : flag(c) + ' ' + c}</button>`).join('');
  $('ccy').querySelectorAll('[data-cc]').forEach((b) => (b.onclick = () => { calCcy = b.dataset.cc; renderCalendar(); }));
  const day = vnDate(now + calDay * 864e5);
  const list = S.calendar.filter((e) => vnDate(e.ts) === day && (calImp === 'all' || goldRelevant(e)) && (calCcy === 'ALL' || e.country === calCcy));
  const nx = nextEvent(S.calendar.filter((e) => (calImp === 'all' || goldRelevant(e)) && (calCcy === 'ALL' || e.country === calCcy)));
  const d = new Date(day + 'T12:00:00Z'), wd = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  const head = `<div class="dayh" style="margin-bottom:4px">${wd[d.getUTCDay()]}, ${+day.slice(8, 10)} tháng ${+day.slice(5, 7)}</div>`;
  $('calendar').innerHTML = head + (list.length ? list.map((e) => {
    const isNext = nx && e === nx, past = e.ts < now - 5 * 60000;
    const act = e.actual ? `<b>${esc(e.actual)}</b>` : isNext ? '<b class="soon">Sắp tới</b>' : past ? '<b>Đã công bố</b>' : '<b>—</b>';
    return `<div class="ce ${isNext ? 'next' : ''} ${past ? 'past' : ''}"><div class="tm">${hm(e.ts)}</div><div class="nm">${esc(e.event)}</div><div class="ic">${/^german/i.test(e.event) ? '🇩🇪' : /^french/i.test(e.event) ? '🇫🇷' : /^italian/i.test(e.event) ? '🇮🇹' : flag(e.country)} ${bars(e.impact)}</div><div class="cols"><div><span>Thực tế:</span>${act}</div><div><span>Dự báo:</span><b>${esc(e.estimate ?? '—')}</b></div><div><span>Trước đó:</span><b>${esc(e.prev ?? '—')}</b></div></div></div>`;
  }).join('') : '<div class="empty">Không có sự kiện phù hợp trong ngày này.</div>') + (calImp === 'imp' ? (() => { const hid = S.calendar.filter((e) => vnDate(e.ts) === day && (calCcy === 'ALL' || e.country === calCcy)).length - list.length; return hid > 0 ? `<div class="source">Đã ẩn ${hid} tin ít ảnh hưởng tới vàng · bấm "Tất cả" để xem.</div>` : ''; })() : '') + `<div class="source">Nguồn: ${esc(S.calSource || '')}. Nguồn miễn phí không có số Thực tế; bấm nút TradingView bên dưới để xem số vừa công bố.</div>`;
}
document.querySelectorAll('[data-ci]').forEach((b) => (b.onclick = () => { document.querySelectorAll('[data-ci]').forEach((x) => x.classList.remove('on')); b.classList.add('on'); calImp = b.dataset.ci; renderCalendar(); }));
document.querySelectorAll('[data-cd]').forEach((b) => (b.onclick = () => { document.querySelectorAll('[data-cd]').forEach((x) => x.classList.remove('on')); b.classList.add('on'); calDay = +b.dataset.cd; renderCalendar(); }));
$('tvBtn').onclick = () => {
  const box = $('tvBox'); box.hidden = !box.hidden; $('tvBtn').textContent = box.hidden ? '📊 Xem bảng TradingView (có số Thực tế)' : '✕ Ẩn bảng TradingView';
  if (box.hidden || box.dataset.loaded) return; box.dataset.loaded = 1;
  // Official TradingView economic-calendar embed widget.
  box.innerHTML = '<div class="tradingview-widget-container"><div class="tradingview-widget-container__widget"></div></div>';
  const sc = document.createElement('script'); sc.src = 'https://s3.tradingview.com/external-embedding/embed-widget-events.js'; sc.async = true;
  sc.textContent = JSON.stringify({ colorTheme: 'dark', isTransparent: true, width: '100%', height: '600', locale: 'vi_VN', importanceFilter: '0,1', countryFilter: 'us,eu,gb,jp,de,cn' });
  box.firstChild.appendChild(sc);
};

// ---------- weekly calendar ----------
let weekFilter = 'hm';
let weekSel = null; // selected day (YYYY-MM-DD), kept across re-renders
function renderWeek() {
  const now = Date.now(), today = vnDate(now);
  const ev = S.calendar.filter((e) => { const c = impactClass(e.impact); return weekFilter === 'all' || (weekFilter === 'h' ? c === 'high' && goldRelevant(e) : goldRelevant(e)); });
  const byDay = new Map();
  for (const e of ev) { const k = vnDate(e.ts); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(e); }
  // Days: Monday of this week → last day with data; weekends only if they have events.
  const t = new Date(today + 'T12:00:00Z'), mon = new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5);
  const lastKey = [...byDay.keys(), today].sort().at(-1);
  const keys = [];
  for (let d = mon; d.toISOString().slice(0, 10) <= lastKey; d = new Date(d.getTime() + 864e5)) {
    const k = d.toISOString().slice(0, 10), w = d.getUTCDay();
    if ((w !== 0 && w !== 6) || byDay.has(k)) keys.push(k);
  }
  if (!weekSel || !keys.includes(weekSel)) weekSel = keys.includes(today) ? today : keys.find((k) => k > today) || keys[0];
  const wd = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'], wdl = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  const dow = (k) => new Date(k + 'T12:00:00Z').getUTCDay();
  const row = (e) => { const c = impactClass(e.impact); return `<div class="wk ${e.ts < now - 30 * 60000 ? 'past' : ''}"><span class="t">${hm(e.ts)}</span><span class="n">${flag(e.country)} ${esc(e.event)}</span><span class="fp">${esc(e.estimate ?? '—')} / ${esc(e.prev ?? '—')}${e.actual ? ' · TT ' + esc(e.actual) : ''}</span><span class="impact ${c}">${c === 'high' ? 'CAO' : c === 'medium' ? 'VỪA' : 'THẤP'}</span></div>`; };
  $('week').innerHTML = `<div class="wtabs" id="wtabs">${keys.map((k) => { const n = (byDay.get(k) || []).length, hi = (byDay.get(k) || []).some((e) => impactClass(e.impact) === 'high'); return `<button class="wtab ${k === weekSel ? 'on' : ''} ${k === today ? 'today' : ''} ${k < today ? 'gone' : ''}" data-day="${k}"><b>${wd[dow(k)]}</b><span>${k.slice(8, 10)}/${k.slice(5, 7)}</span><i class="${hi ? 'hi' : ''}">${n || '–'}</i></button>`; }).join('')}</div>
  <div class="wslider" id="wslider">${keys.map((k) => { const list = byDay.get(k) || []; return `<div class="wpage" data-day="${k}"><div class="dayh ${k === today ? 'is-today' : ''}">${wdl[dow(k)]}, ${k.slice(8, 10)}/${k.slice(5, 7)}${k === today ? ' · HÔM NAY' : ''} · ${list.length} tin</div>${list.length ? list.map(row).join('') : '<div class="empty">Không có tin ảnh hưởng tới vàng.</div>'}</div>`; }).join('')}</div>
  <div class="source">← Vuốt ngang để chuyển ngày · Dự báo / Trước · giờ Việt Nam · ${esc(S.calSource || '')}. Tin đã qua được làm mờ.</div>`;
  const sl = $('wslider'), tabs = $('wtabs');
  const goTo = (k, smooth) => { const pg = sl.querySelector(`[data-day="${k}"]`); if (pg) sl.scrollTo({ left: pg.offsetLeft - sl.offsetLeft, behavior: smooth ? 'smooth' : 'auto' }); };
  const mark = (k) => { weekSel = k; tabs.querySelectorAll('.wtab').forEach((b) => b.classList.toggle('on', b.dataset.day === k)); const b = tabs.querySelector(`[data-day="${k}"]`); if (b) tabs.scrollTo({ left: b.offsetLeft - tabs.offsetLeft - tabs.clientWidth / 2 + b.clientWidth / 2, behavior: 'smooth' }); };
  tabs.querySelectorAll('.wtab').forEach((b) => (b.onclick = () => { mark(b.dataset.day); goTo(b.dataset.day, true); }));
  let tm; sl.onscroll = () => { clearTimeout(tm); tm = setTimeout(() => { const i = Math.round(sl.scrollLeft / sl.clientWidth); if (keys[i] && keys[i] !== weekSel) mark(keys[i]); }, 80); };
  requestAnimationFrame(() => { goTo(weekSel, false); mark(weekSel); });
}
document.querySelectorAll('[data-wk]').forEach((b) => (b.onclick = () => { document.querySelectorAll('[data-wk]').forEach((x) => x.classList.remove('active')); b.classList.add('active'); weekFilter = b.dataset.wk; renderWeek(); }));

// ---------- bell / inbox ----------
const INBOX_KEY = 'fp_inbox', STATE_KEY = 'fp_alert_state';
let inbox = JSON.parse(localStorage.getItem(INBOX_KEY) || '[]');
const astate = JSON.parse(localStorage.getItem(STATE_KEY) || '{}');
let inboxFilter = 'all', firstRun = !localStorage.getItem(INBOX_KEY);
const saveInbox = () => { inbox = inbox.sort((a, b) => b.ts - a.ts).slice(0, 80); localStorage.setItem(INBOX_KEY, JSON.stringify(inbox)); localStorage.setItem(STATE_KEY, JSON.stringify(astate)); renderInbox(); };
const ICON = { price: '💰', news: '📰', event: '📅', bias: '🧭' };
function pushNote(id, type, title, body, url, opts = {}) {
  if (inbox.some((n) => n.id === id)) return;
  inbox.push({ id, type, title, body, url: url || '', ts: opts.ts || Date.now(), read: !!opts.silent });
  if (opts.silent) return;
  const b = $('bell'); b.classList.remove('ring'); void b.offsetWidth; b.classList.add('ring');
  if ('Notification' in window && Notification.permission === 'granted' && !pushOn()) {
    const t = `${ICON[type] || '🔔'} ${title}`;
    (navigator.serviceWorker ? navigator.serviceWorker.ready.then((r) => r.showNotification(t, { body, tag: id, icon: 'icon-192.png' })) : Promise.reject()).catch(() => { try { new Notification(t, { body, tag: id }); } catch { /* inbox still works */ } });
  }
}
function renderInbox() {
  const unread = inbox.filter((n) => !n.read).length;
  for (const b of [$('badge'), $('navBadge')]) { b.hidden = !unread; b.textContent = unread > 99 ? '99+' : unread; }
  const list = inbox.filter((n) => inboxFilter === 'all' || n.type === inboxFilter || (inboxFilter === 'price' && n.type === 'bias'));
  $('inboxList').innerHTML = list.length ? list.map((n) => `<div class="nt ${n.read ? '' : 'unread'}"><div class="ic">${ICON[n.type] || '🔔'}</div><div><strong>${esc(n.title)}</strong><p>${esc(n.body)}</p><div class="source">${new Date(n.ts).toLocaleString('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}${n.url ? ` · <a target="_blank" rel="noopener" href="${safeUrl(n.url)}">Đọc ↗</a>` : ''}</div></div></div>`).join('') : '<div class="empty">Chưa có thông báo.</div>';
  $('pushBtn').textContent = 'Notification' in window && typeof CFG !== 'undefined' && pushOn() ? '✓ Đã bật thông báo' : '🔔 Bật thông báo';
}

const GOLD_NEWS_RE = /\b(gold|xau|bullion|precious metals?|silver|fed|fomc|powell|federal reserve|dollar|dxy|greenback|treasur(y|ies)|yields?|inflation|cpi|pce|ppi|interest rates?|rate (cut|hike)s?|central banks?|ecb|boj|boe|pboc|safe.haven|geopolitic\w*|war|tariffs?|sanctions?|recession|jobs report|payrolls?|jobless)\b/i;
const goldNews = (n) => GOLD_NEWS_RE.test(n.headline_en || n.headline || '') || /\b(gold|xau|bullion)\b/i.test(n.summary_en || n.summary || '');
const GOLD_RE = /\b(gold|xau|bullion|precious metals?|spot gold)\b|vàng/i;
// ---------- bell settings (saved on this device) ----------
const SET_KEY = 'fp_bell_settings';
const SET_DEF = { price: true, pricePct: 0.5, level: true, levelStep: 25, hilo: true, news: true, event: true, eventImp: 'gold', lead60: true, lead15: true, ccy: { USD: true, EUR: true, GBP: true, JPY: true, CNY: true, CHF: true }, bias: true };
const SET = Object.assign({}, SET_DEF, JSON.parse(localStorage.getItem(SET_KEY) || '{}')); SET.ccy = Object.assign({}, SET_DEF.ccy, SET.ccy || {});
const saveSet = () => localStorage.setItem(SET_KEY, JSON.stringify(SET));
function renderSettings() {
  const ck = (k, label, sub = '') => `<label class="st"><input type="checkbox" data-set="${k}" ${SET[k] ? 'checked' : ''}><span><b>${label}</b>${sub ? `<small>${sub}</small>` : ''}</span></label>`;
  const sel = (k, opts) => `<select data-sel="${k}">${opts.map(([v, t]) => `<option value="${v}" ${String(SET[k]) === String(v) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('setPane').innerHTML = `
    <div class="sg">📲 Báo ra màn hình khóa</div>
    <div class="st"><span><b>Cách 1 · Luôn báo, kể cả khi tắt app (khuyên dùng)</b><small>Cài app miễn phí <b>ntfy</b> (App Store / Google Play) → bấm + → nhập chủ đề bên dưới → Subscribe. Máy chủ gửi báo giá vàng ±0,5%, phá mốc 25 USD, tin vàng mới, nhắc lịch trước 60 và 15 phút.</small>${NTFY ? `<div class="ntfy"><code>${esc(NTFY)}</code><button class="chip" id="cpTopic">Sao chép</button><a class="chip" href="https://ntfy.sh/${esc(NTFY)}" target="_blank" rel="noopener">Mở ntfy ↗</a></div>` : '<small>Đang tải chủ đề…</small>'}</span></div>
    <div class="st"><span><b>Cách 2 · Báo từ app này</b><small>${standalone ? 'Bạn đang mở từ Màn hình chính.' : 'iPhone: mở trang bằng Safari → Chia sẻ → <b>Thêm vào MH chính</b> → mở Forex Pulse từ Màn hình chính.'} Rồi bấm <b>Bật báo trên máy</b>. Chỉ báo khi app đang mở hoặc vừa chạy nền.</small></span></div>
    <div class="sg">💰 Giá vàng</div>
    ${ck('price', 'Biến động mạnh', 'Báo khi giá chạy ' + sel('pricePct', [[0.3, '±0,3%'], [0.5, '±0,5%'], [1, '±1%']]) + ' từ lần báo trước')}
    ${ck('level', 'Phá mốc tròn', 'Mỗi ' + sel('levelStep', [[10, '10 USD'], [25, '25 USD'], [50, '50 USD']]))}
    ${ck('hilo', 'Đỉnh / đáy mới trong ngày')}
    <div class="sg">📰 Tin tức</div>
    ${ck('news', 'Tin vàng mới')}
    <div class="sg">📅 Lịch kinh tế</div>
    ${ck('event', 'Nhắc trước giờ ra tin', sel('eventImp', [['high', 'Chỉ tin mức Cao'], ['gold', 'Cao + Vừa (ảnh hưởng vàng)']]))}
    <div class="st row">${['lead60', 'lead15'].map((k) => `<label><input type="checkbox" data-set="${k}" ${SET[k] ? 'checked' : ''}> Trước ${k === 'lead60' ? 60 : 15} phút</label>`).join('')}</div>
    <div class="st row">${Object.keys(SET_DEF.ccy).map((c) => `<label><input type="checkbox" data-ccy="${c}" ${SET.ccy[c] ? 'checked' : ''}> ${flag(c)} ${c}</label>`).join('')}</div>
    <div class="sg">🧭 Phân tích</div>
    ${ck('bias', 'Đánh giá xu hướng thay đổi')}
    <div class="source">Cài đặt lưu trên máy này.</div>`;
  const cp = $('cpTopic'); if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(NTFY); cp.textContent = '✓ Đã chép'; } catch {} };
  $('setPane').querySelectorAll('[data-set]').forEach((i) => (i.onchange = () => { SET[i.dataset.set] = i.checked; saveSet(); }));
  $('setPane').querySelectorAll('[data-sel]').forEach((i) => (i.onchange = () => { const v = i.value; SET[i.dataset.sel] = isNaN(+v) ? v : +v; saveSet(); }));
  $('setPane').querySelectorAll('[data-ccy]').forEach((i) => (i.onchange = () => { SET.ccy[i.dataset.ccy] = i.checked; saveSet(); }));
}

function checkAlerts() {
  const now = Date.now(), g = S.market?.gold;
  // 1) Price alerts
  if (g?.price) {
    const p = g.price, ref = astate.ref;
    if (!ref) astate.ref = p;
    else {
      const mv = ((p - ref) / ref) * 100;
      if (Math.abs(mv) >= SET.pricePct) { if (SET.price) pushNote(`px_${Math.round(now / 60000)}`, 'price', `Vàng ${mv > 0 ? 'tăng' : 'giảm'} ${fmt(Math.abs(mv), 2)}% → ${fmt(p, 2)}`, `Từ ${fmt(ref, 2)} lên ${fmt(p, 2)} USD/oz (${sign(p - ref)} USD).`.replace(' lên ', mv > 0 ? ' lên ' : ' xuống ')); astate.ref = p; }
    }
    const step = SET.levelStep || 25, lvl = Math.floor(p / step) * step;
    if (SET.level && astate.lvl != null && astate.step === step && lvl !== astate.lvl) {
      const up = lvl > astate.lvl, mark = up ? lvl : astate.lvl;
      pushNote(`lv_${mark}_${up ? 'u' : 'd'}_${vnDate(now)}`, 'price', `Vàng ${up ? 'vượt lên trên' : 'thủng xuống dưới'} ${fmt(mark, 0)}`, `Giá hiện tại ${fmt(p, 2)}. Mốc tròn ${step} USD thường là vùng phản ứng ngắn hạn.`);
    }
    astate.lvl = lvl; astate.step = step;
    const day = vnDate(now);
    if (SET.hilo && g.high != null && astate.hiDay === day && astate.hi != null && p > astate.hi + 0.5) pushNote(`hi_${day}_${Math.round(p)}`, 'price', `Vàng lập đỉnh mới trong ngày ${fmt(p, 2)}`, `Vượt đỉnh trước đó ${fmt(astate.hi, 2)}.`);
    if (SET.hilo && g.low != null && astate.hiDay === day && astate.lo != null && p < astate.lo - 0.5) pushNote(`lo_${day}_${Math.round(p)}`, 'price', `Vàng thủng đáy trong ngày ${fmt(p, 2)}`, `Xuống dưới đáy trước đó ${fmt(astate.lo, 2)}.`);
    if (astate.hiDay !== day) { astate.hiDay = day; astate.hi = g.high ?? p; astate.lo = g.low ?? p; }
    astate.hi = Math.max(astate.hi ?? p, g.high ?? p, p); astate.lo = Math.min(astate.lo ?? p, g.low ?? p, p);
  }
  // 2) Gold news (first visit: keep the latest 5 as already read, no popup)
  if (SET.news) S.news.filter((n) => GOLD_RE.test(en(n))).slice(0, firstRun ? 5 : 15).forEach((n) => {
    if (n.datetime && now - n.datetime * 1000 > 36 * 3600e3) return;
    pushNote('nw_' + (n.url || n.headline), 'news', n.headline, `${n.source || ''}${n.summary ? ' · ' + n.summary.slice(0, 140) : ''}`, n.url, { ts: n.datetime ? n.datetime * 1000 : now, silent: firstRun });
  });
  // 3) Calendar reminders 60 and 15 min ahead (US high/medium)
  if (SET.event) S.calendar.filter((e) => goldRelevant(e) && SET.ccy[e.country] && (SET.eventImp !== 'high' || impactClass(e.impact) === 'high')).forEach((e) => {
    const mins = (e.ts - now) / 60000, pb = e.country === 'USD' ? playbook(e.event) : null;
    const hint = pb ? (pb[1] === 0 ? 'Diều hâu → bất lợi cho vàng; ôn hòa → hỗ trợ.' : pb[1] > 0 ? 'Cao hơn dự báo → USD mạnh → bất lợi cho vàng.' : 'Thấp hơn dự báo → USD mạnh → bất lợi cho vàng.') : '';
    for (const lead of [60, 15]) if (SET['lead' + lead] && mins > 0 && mins <= lead && mins > lead - 45) pushNote(`ev_${lead}_${e.ts}_${e.event}`, 'event', `${lead === 15 ? '⏰ 15 phút nữa' : 'Trong 60 phút'}: ${flag(e.country)} ${e.event} (${hm(e.ts)})`, `Mức ${impactClass(e.impact) === 'high' ? 'Cao' : 'Trung bình'} · Dự báo ${e.estimate ?? '—'} · Trước ${e.prev ?? '—'}. ${hint}`);
  });
  // 4) Bias change
  const v = S.verdict;
  if (v && v !== 'CHƯA ĐỦ DỮ LIỆU') { if (SET.bias && astate.bias && astate.bias !== v) pushNote(`bias_${now}`, 'bias', `Đánh giá đổi: ${astate.bias} → ${v}`, 'Theo quy tắc DXY, lợi suất, đà giá và sắc thái tin.'); astate.bias = v; }
  firstRun = false; saveInbox();
}

// ---------- refresh loops ----------
// Data files are rebuilt by GitHub Actions every ~10 min. Gold spot is also polled live in the browser.
const data = (f) => api(`data/${f}?t=${Math.floor(Date.now() / 60000)}`);
async function loadData() {
  const [m, n, c] = await Promise.allSettled([data('market.json'), data('news.json'), data('calendar.json')]);
  if (m.status === 'fulfilled') { const live = S.market?.gold?.live ? S.market.gold : null; S.market = m.value; S.dxy = { dxy: m.value.dxy }; if (live && live.timestamp > (S.market.gold?.timestamp || 0)) applyLive(live.price, live.timestamp); }
  if (n.status === 'fulfilled') { S.news = n.value.news || []; renderNews(); } else $('news').innerHTML = '<div class="empty">Chưa tải được tin.</div>';
  if (c.status === 'fulfilled') { S.calendar = c.value.events || []; S.calSource = c.value.source || ''; } else $('calendar').innerHTML = '<div class="empty">Chưa tải được lịch.</div>';
  return [m, n, c];
}
function applyLive(price, ts) {
  const g = S.market?.gold; if (!g || !Number.isFinite(price)) return;
  g.price = price; g.timestamp = ts; g.live = true;
  if (g.prevClose) g.changePct = ((price - g.prevClose) / g.prevClose) * 100;
  if (g.high != null && price > g.high) g.high = price;
  if (g.low != null && price < g.low) g.low = price;
}
// Live gold ticks: poll every LIVE_MS while the page is visible; keep ~2h of ticks for the sparkline.
const LIVE_MS = 5000, TICK_KEY = 'fp_ticks';
let ticks = JSON.parse(sessionStorage.getItem(TICK_KEY) || '[]'), lastPx = null, liveFails = 0, liveBusy = false;
function drawSpark() {
  const el = $('spark'); if (!el) return;
  const pts = ticks.slice(-240); if (pts.length < 2) { el.innerHTML = ''; return; }
  const vs = pts.map((t) => t[1]), lo = Math.min(...vs), hi = Math.max(...vs), rg = hi - lo || 1;
  const d = pts.map((t, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * 200).toFixed(1)},${(38 - ((t[1] - lo) / rg) * 36).toFixed(1)}`).join('');
  const up = vs.at(-1) >= vs[0], c = up ? '#43d6a0' : '#ff737d';
  el.innerHTML = `<path d="${d}L200,40L0,40Z" fill="${c}" opacity=".12"/><path d="${d}" fill="none" stroke="${c}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`;
}
async function liveGold() {
  if (liveBusy || document.hidden) return; liveBusy = true;
  try {
    const j = await api('https://api.gold-api.com/price/XAU'), px = Number(j.price), ts = Date.parse(j.updatedAt) || Date.now();
    if (!Number.isFinite(px)) throw Error('bad price');
    applyLive(px, ts);
    if (!ticks.length || ticks.at(-1)[1] !== px) { ticks.push([Date.now(), px]); ticks = ticks.filter((t) => Date.now() - t[0] < 2 * 3600e3); sessionStorage.setItem(TICK_KEY, JSON.stringify(ticks)); }
    renderMarket();
    if (lastPx != null && px !== lastPx) { const g = $('gold'); g.classList.remove('flash-up', 'flash-down'); void g.offsetWidth; g.classList.add(px > lastPx ? 'flash-up' : 'flash-down'); }
    lastPx = px; liveFails = 0;
    $('liveDot').className = 'live'; $('goldtime').textContent = 'Giá lúc ' + new Date(ts).toLocaleTimeString('vi-VN', { timeZone: TZ, hour12: false }) + ' · gold-api.com';
    drawSpark();
    if (!S._lastBrief || Date.now() - S._lastBrief > 15000) { S._lastBrief = Date.now(); buildBrief(); checkAlerts(); }
  } catch { if (++liveFails >= 3) $('liveDot').className = 'live off'; }
  finally { liveBusy = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { liveGold(); paint && loadData().then(paint); } });
function paint(results) {
  renderMarket(); renderRegime(); renderVol(); if (S.calendar.length) { renderCalendar(); renderWeek(); } buildBrief(); checkAlerts();
  const ok = results.some((x) => x.status === 'fulfilled');
  $('connection').textContent = ok ? '● Đã kết nối dữ liệu' : '● Chưa có dữ liệu';
  $('connection').className = 'pill status ' + (ok ? 'ok' : '');
  const f = S.market?.fetchedAt;
  $('banner').textContent = 'Dữ liệu thị trường cập nhật lúc ' + (f ? new Date(f).toLocaleString('vi-VN', { timeZone: TZ }) : '—') + ' (tự động ~10 phút/lần). Giá vàng spot chạy liên tục mỗi 5 giây khi trang mở.';
}
async function refreshAll() { $('connection').textContent = '● Đang cập nhật'; const r = await loadData(); paint(r); liveGold(); }

// ---------- bottom menu (phones): one tab at a time; wide screens show every section ----------
const TABS = [...document.querySelectorAll('[data-go]')].map((b) => b.dataset.go);
function showTab(tab) {
  if (!TABS.includes(tab)) tab = 'home';
  document.querySelectorAll('[data-tab]').forEach((el) => el.classList.toggle('off', !el.dataset.tab.split(' ').includes(tab)));
  document.querySelectorAll('[data-go]').forEach((b) => { const on = b.dataset.go === tab; b.classList.toggle('on', on); on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'); });
  history.replaceState(null, '', tab === 'home' ? location.pathname + location.search : '#' + tab);
  if (tab === 'cal' && S.calendar.length) renderWeek(); // the day slider can only position itself while visible
}
document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => { showTab(b.dataset.go); scrollTo(0, 0); }));
showTab(location.hash.slice(1));

$('refresh').onclick = refreshAll;
$('copy').onclick = async () => { try { await navigator.clipboard.writeText(S.briefText || ''); $('copy').textContent = '✅ Đã sao chép'; } catch { $('copy').textContent = '⚠️ Không sao chép được'; } setTimeout(() => ($('copy').textContent = '📋 Sao chép bản tin'), 2000); };
$('bell').onclick = () => { showTab('noti'); $('inbox').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); };
$('setBtn').onclick = () => { const sp = $('setPane'), on = sp.hidden; sp.hidden = !on; $('inboxList').hidden = on; $('setBtn').classList.toggle('on', on); if (on) renderSettings(); };
$('readAll').onclick = () => { inbox.forEach((n) => (n.read = true)); saveInbox(); };
$('pushBtn').onclick = async () => { try { await enablePush(false); } catch (e) { alert('Không bật được: ' + e.message); } renderInbox(); renderPushBar(); };
document.querySelectorAll('[data-nf]').forEach((b) => (b.onclick = () => { document.querySelectorAll('[data-nf]').forEach((x) => x.classList.remove('on')); b.classList.add('on'); inboxFilter = b.dataset.nf; renderInbox(); }));
$('inboxList').addEventListener('click', () => setTimeout(() => { inbox.forEach((n) => (n.read = true)); saveInbox(); }, 1500));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
let NTFY = '', CFG = {};
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const b64ToU8 = (b) => { const p = '='.repeat((4 - (b.length % 4)) % 4), r = atob((b + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
const pushOn = () => localStorage.getItem('fp_push_key') && localStorage.getItem('fp_push_key') === CFG.vapidPublicKey && Notification.permission === 'granted';
async function enablePush(silent) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    if (!silent) alert(isIOS && !isStandalone() ? 'Trên iPhone: bấm nút Chia sẻ của Safari → "Thêm vào MH chính", mở Forex Pulse từ Màn hình chính rồi bấm lại nút này.' : 'Trình duyệt này chưa hỗ trợ thông báo đẩy.');
    return false;
  }
  if (!CFG.vapidPublicKey || !CFG.subsTopic) { if (!silent) alert('Máy chủ thông báo đang khởi động, bạn thử lại sau ít phút.'); return false; }
  const perm = silent ? Notification.permission : await Notification.requestPermission();
  if (perm !== 'granted') { if (!silent) alert('Bạn chưa cho phép thông báo. Vào Cài đặt của máy → Thông báo → Forex Pulse để bật.'); return false; }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && localStorage.getItem('fp_push_key') !== CFG.vapidPublicKey) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(CFG.vapidPublicKey) });
  await fetch(`https://ntfy.sh/${CFG.subsTopic}`, { method: 'POST', body: JSON.stringify({ sub: sub.toJSON(), key: CFG.vapidPublicKey }) });
  localStorage.setItem('fp_push_key', CFG.vapidPublicKey);
  if (!silent) alert('Đã bật thông báo. Trong vài phút bạn sẽ nhận tin "✅ Đã bật thông báo Forex Pulse".');
  return true;
}
fetch('data/config.json', { cache: 'no-cache' }).then((r) => r.json()).then((c) => {
  CFG = c; NTFY = c.ntfyTopic || '';
  // Server keys changed (or subscription lost): re-register quietly if permission was already given.
  if ('Notification' in window && Notification.permission === 'granted' && localStorage.getItem('fp_push_key') && localStorage.getItem('fp_push_key') !== c.vapidPublicKey) enablePush(true).catch(() => {});
  renderInbox(); renderPushBar();
}).catch(() => {});
function renderPushBar() {
  const el = $('pushBar'); if (!el) return;
  const on = 'Notification' in window && pushOn();
  el.hidden = false;
  el.innerHTML = on ? '🔔 Thông báo đẩy đã bật trên máy này' : (isIOS && !isStandalone() ? '<span>📲 iPhone: bấm Chia sẻ → <b>Thêm vào MH chính</b>, mở Forex Pulse từ Màn hình chính rồi bấm <b>Bật thông báo</b>.</span>' : '<span>📲 Nhận báo giá vàng, tin vàng, lịch kinh tế ra màn hình khóa</span>') + `<button class="btn" id="pushBig">${on ? 'Gửi lại đăng ký' : '🔔 Bật thông báo'}</button>`;
  if (on) el.innerHTML += '<button class="btn" id="pushBig" style="display:none"></button>';
  const b = $('pushBig'); if (b) b.onclick = async () => { b.disabled = true; try { await enablePush(false); } finally { b.disabled = false; renderInbox(); renderPushBar(); } };
}
renderInbox();
document.querySelectorAll('[data-filter]').forEach((b) => (b.onclick = () => { document.querySelectorAll('[data-filter]').forEach((x) => x.classList.remove('active')); b.classList.add('active'); filter = b.dataset.filter; renderNews(); }));

refreshAll();
setInterval(async () => paint(await loadData()), 120000);
setInterval(liveGold, LIVE_MS); drawSpark();
setInterval(() => { if (S.calendar.length) { renderCalendar(); renderWeek(); } }, 60000);
