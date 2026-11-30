import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NextAI Group OS — Web Portal Điều Hành Chủ Tịch & Giao Việc 3 Tầng",
  description:
    "Hệ điều hành Tập đoàn Công ty Mẫu 1 Người NextAI chạy trên Node.js + Next.js + MySQL + Cloudflare Tunnel, tích hợp Giao việc 3 tầng (Chủ tịch ➔ CEO ➔ Phòng ban ➔ Agent), Phòng Nhân sự AI, Cảnh báo AI Keys và Văn phòng 3D.",
  icons: {
    icon: "/nextai-apple-mark.jpg",
    apple: "/nextai-apple-mark.jpg",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f5f5f7",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
