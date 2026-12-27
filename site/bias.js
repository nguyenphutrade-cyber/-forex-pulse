// Rule-based short-term bias for gold. Shared by the page (app.js) and the alert bot (scripts/push-alerts.mjs),
// so the bias shown in the app and the one sent to the lock screen follow the same rules.
globalThis.FPBias = (() => {
  const fmt = (v, d = 2) => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—'; };
  const sign = (n, d = 2) => (n >= 0 ? '+' : '') + fmt(n, d);
  const en = (n) => `${n.headline_en || n.headline || ''} ${n.summary_en || n.summary || ''}`;

  function factorRows(market, news) {
    const g = market?.gold, y = market?.yield10y, d = market?.dxy;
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
    const t = newsTone(news || []);
    if (t.total) {
      const s = t.score <= -2 ? -1 : t.score >= 2 ? 1 : 0; score += s; counted++;
      rows.push([`Sắc thái tin tức (${t.hawk} tin USD/lợi suất mạnh · ${t.dove} tin hỗ trợ vàng)`, s < 0 ? 'Nghiêng diều hâu' : s > 0 ? 'Nghiêng bồ câu' : 'Trung tính', s]);
    }
    return { rows, score, counted };
  }

  function newsTone(news) {
    const hawk = /(rate hike|hawkish|hike rates|dollar (rises|gains|strengthens|jumps)|yields? (rise|climb|jump|surge)|strong (jobs|data)|hot inflation|gold (falls|drops|slides|slumps|retreats))/i;
    const dove = /(rate cut|dovish|cut rates|dollar (falls|slips|weakens|drops)|yields? (fall|drop|slide|ease)|weak (jobs|data)|safe.haven|gold (rises|gains|climbs|jumps|rallies))/i;
    let h = 0, d = 0;
    for (const n of news.slice(0, 40)) { const t = en(n); if (hawk.test(t)) h++; if (dove.test(t)) d++; }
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

  return { factorRows, verdict };
})();
