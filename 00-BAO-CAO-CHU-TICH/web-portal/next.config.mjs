/** @type {import('next').NextConfig} */
const nextConfig = {
  // 21/12/2026: allow building into a side directory (NEXT_DIST_DIR=.next-staging) while the LIVE server keeps
  // serving from .next, then swap directories atomically on restart. Default stays ".next".
  distDir: process.env.NEXT_DIST_DIR || ".next",
  serverExternalPackages: ["mysql2"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
