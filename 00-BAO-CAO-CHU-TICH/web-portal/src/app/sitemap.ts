import type { MetadataRoute } from "next";
import { PORTAL_ROUTES } from "@/lib/seo-routes";
import { getCompletedDeliverablesOverview } from "@/lib/deliverables-service";

export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = (process.env.NEXT_PUBLIC_SITE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
  const now = new Date();

  const menuEntries: MetadataRoute.Sitemap = [
    { url: `${baseUrl}/`, lastModified: now, changeFrequency: "daily", priority: 1.0 },
    ...PORTAL_ROUTES.map((r) => ({
      url: `${baseUrl}${r.href}`,
      lastModified: now,
      changeFrequency: "daily" as const,
      priority: 0.9,
    })),
  ];

  let reportEntries: MetadataRoute.Sitemap = [];
  try {
    const ov = getCompletedDeliverablesOverview();
    reportEntries = ov.artifacts.map((a) => ({
      url: `${baseUrl}${a.seo_url}`,
      lastModified: new Date(a.mtime_ms || Date.now()),
      changeFrequency: "weekly" as const,
      priority: 0.75,
    }));
  } catch {}

  return [...menuEntries, ...reportEntries];
}
