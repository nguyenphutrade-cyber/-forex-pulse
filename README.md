# Forex Pulse — XAUUSD Command Center

Trang tin thị trường Forex/vàng tự động, chạy hoàn toàn miễn phí trên GitHub Pages + GitHub Actions. Không cần đăng nhập, không cần khóa API.

## Cách hoạt động
- `.github/workflows/update.yml` chạy mỗi ~10 phút: `scripts/fetch-data.mjs` lấy dữ liệu, ghi `site/data/*.json`, rồi triển khai thư mục `site/` lên GitHub Pages.
- Trình duyệt đọc các file JSON đó, đồng thời lấy giá vàng spot trực tiếp mỗi 30 giây.
- Bản tin phân tích (5 phần như bản tin mẫu) được tạo tự động bằng quy tắc cố định trong `site/app.js`.

## Nguồn dữ liệu (miễn phí, không khóa)
| Dữ liệu | Nguồn |
|---|---|
| Giá vàng spot XAU/USD | gold-api.com |
| Đỉnh/đáy ngày, đóng cửa trước | Yahoo Finance GC=F (đã trừ chênh lệch với spot, là ước tính) |
| Nến M15 (H1, H4 ghép từ M15) cho bộ lọc sideway/trend | Yahoo Finance GC=F (Bollinger đã quy về giá spot) |
| Nến giây (5, 15, 30 giây, 1 phút) | Giá khớp lệnh hợp đồng vĩnh cửu XAUUSDT, Binance Futures (`site/seconds.js`, chạy ngay trên trình duyệt) |
| DXY | Yahoo Finance DX-Y.NYB |
| Lợi suất Mỹ 10 năm | Yahoo Finance ^TNX |
| Lịch kinh tế Mỹ | Forex Factory weekly JSON feed |
| Tin tức | RSS: Investing.com, ForexLive |

## Quy tắc đánh giá
Mỗi yếu tố cho điểm −1 (bất lợi cho vàng), 0, +1: DXY thay đổi > ±0,15%; lợi suất 10 năm > ±3 bp; giá vàng > ±0,5%; sắc thái tin tức (từ khóa). Tổng ≤ −2: BẤT LỢI CHO VÀNG; ≥ +2: THUẬN LỢI.

## Bộ lọc sideway / trend
`scripts/regime.mjs` tính ADX(14) và Bollinger(20, 2) cho M15, H1, H4, chỉ dùng nến đã đóng. "ADX đang tăng" nghĩa là ADX[1] > ADX[2] > ADX[3].

| Trạng thái | Điều kiện |
|---|---|
| Trend tăng / giảm | ADX ≥ 25 và đang tăng; chiều theo +DI / −DI |
| Trend chững lại | ADX ≥ 25 nhưng không tăng liên tiếp |
| Chớm trend | ADX từ 20 đến dưới 25 và đang tăng |
| Sideway | Các trường hợp còn lại |

Bollinger không quyết định trạng thái; dải được ghi "co hẹp" khi độ rộng nằm trong 20% thấp nhất của 100 nến gần nhất. H4 ghép theo giờ server MT5 phổ biến (New York + 7 giờ).

## Biến động sắp tới (24 giờ)
Mức nền so biên độ 24 nến H1 đã đóng gần nhất với biên độ trung bình 60 ngày của đúng các giờ đó: dưới 0,8 lần là Thấp, trên 1,2 lần là Cao, còn lại là Vừa. Có tin mức Cao ảnh hưởng vàng trong 24 giờ tới thì tăng một bậc. Biên độ ngày lấy trung vị 20 phiên gần nhất.

## Thông báo
Các công tắc trong mục Thông báo lưu trên từng máy và được gửi cho bot cùng đăng ký Web Push, nên máy nào chỉ nhận loại đang bật trên máy đó (`readPrefs`, `alertsFor` trong `scripts/push-alerts.mjs`). Đổi công tắc có hiệu lực ở lần bot chạy kế tiếp. 

Đăng ký được lưu ở một Cloudflare Worker nhỏ trong `worker/` (KV, gói miễn phí), vì ntfy.sh chặn yêu cầu gửi từ trang web; địa chỉ của nó đặt ở `PUSH_API` trong `update.yml`. Danh sách máy chỉ bot đọc được, nhờ chữ ký bằng khóa VAPID. Kênh ntfy dùng chung cho mọi người nên không theo công tắc. Quy tắc đánh giá xu hướng nằm ở `site/bias.js`, dùng chung cho trang và bot.

## Giới hạn
- Nến giây dùng giá hợp đồng XAUUSDT, có thể lệch vài USD so với giá spot và giá của sàn. Nguồn spot miễn phí (gold-api.com) chỉ đổi giá 30 giây một lần nên không dựng được nến giây.
- BB(20, 2) và MACD(12, 26, 9) trên nến giây tính theo giá đóng, gồm cả nến đang chạy, nên giá trị ở nến cuối còn thay đổi. Mất kết nối làm thiếu nến thì chỉ báo tính lại từ đầu.
- Không phải dữ liệu tick của sàn; lịch GitHub Actions có thể trễ vài phút.
- Lịch Forex Factory không có số thực tế; nguồn công khai có thể thay đổi định dạng.
- Thông báo màn hình khóa do bot gửi sau mỗi lần cập nhật, nên có thể trễ khoảng 10 phút.
- Báo giao phiên Âu (London mở cửa, khoảng 14:00 giờ Việt Nam mùa hè, 15:00 mùa đông): nếu từ lúc đó tới 6:00 sáng hôm sau có tin mức Cao ảnh hưởng vàng, bot gửi một thông báo liệt kê giờ ra tin.
- Không kết nối MT5, không đặt lệnh. Không phải khuyến nghị đầu tư.

## Chạy tay
`node scripts/fetch-data.mjs site/data` rồi mở `site/index.html` qua một web server tĩnh.
