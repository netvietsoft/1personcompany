import type { MetadataRoute } from "next";
import {
  PORTAL_ROUTES,
  buildWorkCeoAsgPath,
  buildWorkChairmanReqPath,
  buildWorkDeptPath,
  buildWorkTaskLeafPath,
} from "@/lib/seo-routes";
import { getCompletedDeliverablesOverview } from "@/lib/deliverables-service";
import { getCompanyConfig } from "@/lib/corp-service";
import { getCeoWorkBoard, getDepartmentTasks } from "@/lib/work-service";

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
    ...[
      "/ban-chu-tich/bao-cao/bao-cao-ads-hang-ngay",
      "/ban-chu-tich/bao-cao/ho-so-trinh-duyet",
      "/ban-chu-tich/bao-cao/doanh-thu-hang-ngay",
      "/ban-chu-tich/bao-cao/chi-phi-hang-ngay",
      "/ban-chu-tich/bao-cao/kinh-doanh-nhan-vien",
      "/giao-viec-tien-do/phong-ceo",
      "/giao-viec-tien-do/phong-ban",
    ].map((p) => ({
      url: `${baseUrl}${p}`,
      lastModified: now,
      changeFrequency: "daily" as const,
      priority: 0.85,
    })),
  ];

  const hierarchyEntries: MetadataRoute.Sitemap = [];
  try {
    const ceo = getCeoWorkBoard();
    for (const r of ceo.chairman_requests) {
      hierarchyEntries.push({ url: `${baseUrl}${buildWorkChairmanReqPath(r.request_id, r.title)}`, lastModified: now, changeFrequency: "daily", priority: 0.8 });
    }
    for (const a of ceo.ceo_assignments) {
      hierarchyEntries.push({ url: `${baseUrl}${buildWorkCeoAsgPath(a.assignment_id, a.title)}`, lastModified: now, changeFrequency: "daily", priority: 0.8 });
    }
    const cfg = getCompanyConfig();
    for (const d of cfg.departments_registry || []) {
      hierarchyEntries.push({ url: `${baseUrl}${buildWorkDeptPath(d.name, "tasks")}`, lastModified: now, changeFrequency: "daily", priority: 0.82 });
      hierarchyEntries.push({ url: `${baseUrl}${buildWorkDeptPath(d.name, "reports")}`, lastModified: now, changeFrequency: "daily", priority: 0.82 });
      const dt = getDepartmentTasks(d.id);
      for (const t of dt.tasks) {
        hierarchyEntries.push({ url: `${baseUrl}${buildWorkTaskLeafPath(d.name, t.task_id, t.title)}`, lastModified: now, changeFrequency: "daily", priority: 0.72 });
      }
    }
  } catch {}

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

  return [...menuEntries, ...hierarchyEntries, ...reportEntries];
}
