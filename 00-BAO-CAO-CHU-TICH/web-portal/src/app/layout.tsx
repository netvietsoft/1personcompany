import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NextAI Group OS v5.1 — Web Portal Điều Hành Chủ Tịch & Văn Phòng 3D",
  description:
    "Hệ điều hành Tập đoàn Công ty Mẫu 1 Người NextAI chạy trên Node.js + Next.js + MySQL + Cloudflare Tunnel, tích hợp Phòng Nhân sự AI, mục Action trực tiếp và Văn phòng 3D ảo.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
