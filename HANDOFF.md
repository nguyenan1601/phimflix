# Handoff — Tích hợp xem bóng đá trực tiếp (Live Football)

- **Ngày tạo:** 2026-12-30
- **Nhánh / Commit gốc:** `main` @ `cdf31fd` (`feat: personalize watch suggestions, add room voting and fix mobile search`)
- **Trạng thái hiện tại:** Đã chốt nguồn API xem bóng đá trực tiếp miễn phí, **chưa sửa code ứng dụng**. Phiên làm việc tiếp theo có thể bắt đầu triển khai luôn sau khi có `SPORTSRC_KEY`.

---

## 1. Nguồn dữ liệu đã chốt

### Nguồn chính: SportSRC API v3
- **Base URL:** `https://api.sportsrc.org/v3/` *(đã kiểm tra thực tế `HTTP 200` ngày 30/12/2026, phiên bản `v3.5`)*
- **Đăng ký API key (miễn phí, không cần thẻ):** `https://my.sportsrc.org`
- **Xác thực:** Header `X-API-KEY: <YOUR_LICENSE_KEY>` (khuyến nghị) hoặc query `?api_key=...`.
- **Quota:** Tính theo ngày (reset `00:00 UTC`), đọc qua header `X-RateLimit-Limit` / `X-RateLimit-Remaining`, hoặc gọi `?type=account` (không tốn quota).
- **Phạm vi gói Free (20 giải lớn, chỉ môn bóng đá `sport=football`):**
  - Premier League (`39`), La Liga (`140`), Serie A (`135`), Bundesliga (`78`), Ligue 1 (`61`), Championship (`40`)
  - UEFA Champions League (`2`), UEFA Europa League (`3`), AFC Champions League Elite (`17`), CONMEBOL Libertadores (`13`), CAF CL (`12`), CONCACAF CL (`16`), OFC CL (`27`)
  - World Cup (`1`), Euro (`4`), Copa America (`9`), AFCON (`6`), Asian Cup (`7`), CONCACAF Gold Cup (`22`), OFC Nations Cup (`806`)
  - Các giải ngoài danh sách trên vẫn trả lịch nhưng gắn `locked: true` và bỏ trống `embedUrl`.

### Các endpoint miễn phí cần dùng
1. **Danh sách trận có luồng xem được (gói Free):**
   ```http
   GET https://api.sportsrc.org/v3/?type=matches&sport=football&locked=0
   ```
   - Tham số tuỳ chọn: `&status=inprogress` (chỉ trận đang đá), `&date=YYYY-MM-DD`.
   - Kiểm tra cờ `has_stream` trên từng trận.
2. **Chi tiết trận & link nhúng player:**
   ```http
   GET https://api.sportsrc.org/v3/?type=detail&id={match_id}
   ```
   - Trả về `data.sources[]`, mỗi phần tử có: `{ id, streamNo, embedUrl, expiresAt, source, hd, language }`.
   - Nhúng `embedUrl` vào `<iframe src="..." allow="fullscreen" allowfullscreen>` (không autoplay).
   - **Quan trọng:** `embedUrl` là link ký ngắn hạn (`expiresAt`) — gọi mới khi người dùng mở trận, **không cache lâu**.
3. **Tiện ích (kiểm tra trạng thái/quota):**
   - `GET https://api.sportsrc.org/v3/?type=account` (cần key, không tốn quota)
   - `GET https://api.sportsrc.org/v3/?type=sports` và `?type=docs` (không cần key)

### Hạn chế cần biết
- Bình luận chủ yếu là tiếng Anh / quốc tế (hiếm bình luận tiếng Việt).
- `embedUrl` thuộc player bên thứ ba nên có thể chứa quảng cáo; không cung cấp link `.m3u8` thô.
- Các giải nhỏ hơn (V-League, vòng loại, cúp quốc gia, giải trẻ/nữ) bị khóa trên gói Free.

### Nguồn phụ tham khảo (nếu mở rộng sau)
- **IPTV-org** (`https://iptv-org.github.io/iptv/categories/sports.m3u`, JSON tại `https://github.com/iptv-org/api`): 467 kênh thể thao công khai hợp pháp (FTA), phát `.m3u8` qua `hls.js`, không có giải trả phí lớn.
- **ScoreBat Video API** (`https://www.scorebat.com/video-api/`): highlight bàn thắng chính thức (lưu ý `/video-api/v3/` cũ đã ngừng cập nhật từ 27/04/2026, phải dùng API mới có token).

---

## 2. Việc cần làm trước khi chạy / deploy

1. Lấy API key tại `https://my.sportsrc.org`.
2. Cấu hình secret `SPORTSRC_KEY`:
   - **Local dev:** thêm vào `.dev.vars` (file này đã có trong `.gitignore`):
     ```ini
     SPORTSRC_KEY=your_license_key_here
     ```
   - **Production (Cloudflare Workers):**
     ```bash
     npx wrangler secret put SPORTSRC_KEY
     ```

---

## 3. Kế hoạch triển khai đề xuất

### Bước 1 — Proxy API trên `worker.js`
Theo đúng pattern `proxyNguonC` hiện có ở `worker.js` để giấu `SPORTSRC_KEY` và kiểm soát cache/quota:
- `GET /api/football/matches` (nhận query tuỳ chọn `status`, `date`):
  - Kiểm tra `env.SPORTSRC_KEY`; thiếu thì trả `503` với thông báo rõ ràng.
  - Gọi `https://api.sportsrc.org/v3/?type=matches&sport=football&locked=0` kèm header `X-API-KEY`.
  - Trả về `Cache-Control: public, max-age=30` (hoặc cache qua `caches.default` 30–60 giây để tiết kiệm quota ngày cho nhiều người xem).
- `GET /api/football/detail?id=<match_id>`:
  - Validate `id` (chặn path traversal / ký tự lạ).
  - Gọi `https://api.sportsrc.org/v3/?type=detail&id=...` kèm `X-API-KEY`.
  - Trả về `Cache-Control: no-store` (vì `embedUrl` có `expiresAt`).
- Chuyển tiếp lỗi upstream hợp lý (`429` khi hết quota, `502`/`503` khi upstream lỗi).

### Bước 2 — Giao diện & điều hướng (`index.html`, `app.js`, CSS)
- **Routes trong `parseRoute()` / `handleRoute()`:**
  - `#football`: danh sách trận đấu (ưu tiên hiển thị nhóm **Đang diễn ra** và **Sắp đá hôm nay**, lọc theo giải hoặc tìm nhanh).
  - `#football/<matchId>`: trang xem trực tiếp gồm player `<iframe>`, thanh chuyển server từ `data.sources[]` (hiện badge `HD` + ngôn ngữ), tỷ số / thông tin sân / trọng tài, nút làm mới link khi `expiresAt` gần hết.
- **Điều hướng (`index.html`):**
  - Thêm `<a href="#football" data-route="football">Bóng đá</a>` vào `.nav-links`.
  - Trên mobile (`.tabbar` hiện đã có 5 mục), cân nhắc bố cục gọn để không tràn thanh dưới (hoặc thêm mục nhanh trên trang chủ + trang danh sách).
- **Bảo mật URL:** Mọi `embedUrl` đi qua `safeUrl(url, { httpsOnly: true })` trước khi gán `iframe.src`.

### Bước 3 — Kiểm thử (`check.js`)
- Thêm unit test cho `parseRoute('#football')`, `parseRoute('#football/<id>')`, và các hàm chuẩn hóa trận/nguồn phát.
- Thêm mock test cho `/api/football/matches` và `/api/football/detail` trong `worker.js` (thiếu key → `503`, `id` sai → `400`, thành công → đúng header `X-API-KEY` & `Cache-Control`).
- Chạy `node check.js` và kiểm tra thực tế bằng `npx wrangler dev`.

---

## 4. Lưu ý ràng buộc của repo (bắt buộc)

Xem thêm `AGENTS.md` và `check.js`:
- **Không dùng `innerHTML`** trong `app.js` (tạo DOM bằng helper `el()`).
- **Không hardcode mã màu hex/rgba ngoài `:root`** trong CSS, và không hardcode mã hex trong `app.js` (trừ inline `<svg>`). Dùng `color-mix(in srgb, var(--token) N%, transparent)`.
- **Mọi `className` trong `app.js` phải có CSS tương ứng** (bị kiểm tra tự động trong `check.js`).
- **Ngân sách kích thước CSS:** `style.css` phải `< 40KB`, `watch.css` phải `< 12KB`. Nếu CSS cho mục bóng đá lớn, cân nhắc tách file riêng tương tự `watch.css` và cập nhật `check.js`.
- **Giữ sạch static assets:** Không để lộ file nội bộ/bí mật qua Cloudflare Assets (đảm bảo đã liệt kê trong `.assetsignore`).

---

## 5. Lệnh nhanh khi pull về máy khác

```bash
git pull origin main
node check.js
npx wrangler d1 migrations apply phimflix --local
npx wrangler dev
```
