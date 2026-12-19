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
| DXY | Yahoo Finance DX-Y.NYB |
| Lợi suất Mỹ 10 năm | Yahoo Finance ^TNX |
| Lịch kinh tế Mỹ | Forex Factory weekly JSON feed |
| Tin tức | RSS: Investing.com, ForexLive |

## Quy tắc đánh giá
Mỗi yếu tố cho điểm −1 (bất lợi cho vàng), 0, +1: DXY thay đổi > ±0,15%; lợi suất 10 năm > ±3 bp; giá vàng > ±0,5%; sắc thái tin tức (từ khóa). Tổng ≤ −2: BẤT LỢI CHO VÀNG; ≥ +2: THUẬN LỢI.

## Giới hạn
- Không phải dữ liệu tick của sàn; lịch GitHub Actions có thể trễ vài phút.
- Lịch Forex Factory không có số thực tế; nguồn công khai có thể thay đổi định dạng.
- Thông báo trình duyệt chỉ hoạt động khi trang đang mở.
- Báo giao phiên Âu (London mở cửa, ~14:00 VN mùa hè / 15:00 VN mùa đông): nếu từ lúc đó tới 6:00 sáng hôm sau có tin mức Cao ảnh hưởng vàng, bot gửi một thông báo liệt kê giờ ra tin.
- Không kết nối MT5, không đặt lệnh. Không phải khuyến nghị đầu tư.

## Chạy tay
`node scripts/fetch-data.mjs site/data` rồi mở `site/index.html` qua một web server tĩnh.
