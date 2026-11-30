# HƯỚNG DẪN ĐƯA WEB PORTAL NEXTAI RA DOMAIN THẬT QUA CLOUDFLARE TUNNEL

Web Portal `NextAI` chạy như một **Web Application Node.js + Next.js + MySQL** tiêu chuẩn trên cổng `3000` (hoặc cổng tùy chỉnh trong `.env.local`). Bạn có thể dùng **Cloudflare Tunnel** để trỏ domain thật (ví dụ `https://portal.nextai.global`) về thẳng máy Windows mà **không cần mở port router hay IP tĩnh**.

---

## Cách 1 — Chạy nhanh trong 30 giây (Cloudflare Quick Tunnel — Không cần cấu hình DNS)
1. Cài `cloudflared` trên Windows:
   ```powershell
   winget install --id Cloudflare.cloudflared
   ```
2. Khởi chạy Web Portal bằng `MO_WEB_PORTAL_CHU_TICH.bat` (mặc định chạy ở `http://127.0.0.1:3000`).
3. Mở thêm 1 terminal chạy:
   ```powershell
   cloudflared tunnel --url http://127.0.0.1:3000
   ```
4. Cloudflare sẽ cấp ngay 1 đường dẫn HTTPS `https://<random>.trycloudflare.com` để bạn mở trên điện thoại từ bất kỳ đâu!

---

## Cách 2 — Gắn Domain Chính Thức (VD: `https://portal.nextai.global`) qua Cloudflare Zero Trust
1. Vào **Cloudflare Dashboard → Zero Trust → Networks → Tunnels → Create a tunnel (`Cloudflared`)**.
2. Đặt tên tunnel `nextai-chairman-portal`, copy **Tunnel Token** dán vào `CLOUDFLARE_TUNNEL_TOKEN` trong `.env.local`.
3. Trong tab **Public Hostname**, trỏ:
   * **Subdomain:** `portal` | **Domain:** `nextai.global`
   * **Service Type:** `HTTP` | **URL:** `host.docker.internal:3000` (nếu chạy bằng Docker) hoặc `127.0.0.1:3000` (nếu chạy trực tiếp `cloudflared` trên Windows).
4. **Khuyến nghị bảo mật bắt buộc khi public ra Internet:**
   * Bật **Cloudflare Access** (chỉ cho phép email của Chủ tịch đăng nhập OTP/Google) **VÀ/HOẶC**
   * Đặt `CHAIRMAN_ACCESS_PIN=<mã bí mật>` trong `.env.local` để Web Portal yêu cầu xác thực trước khi thao tác can thiệp!
