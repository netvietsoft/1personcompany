import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findDeliverableBySlugOrPath, readDeliverableFileSafely } from "@/lib/deliverables-service";
import { getCompanyConfig } from "@/lib/corp-service";
import ReportDetailClient from "@/components/ReportDetailClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const matched = findDeliverableBySlugOrPath(slug);
  if (!matched) {
    return { title: "Không tìm thấy báo cáo — NextAI Group OS" };
  }
  const cleanTitle = matched.filename.replace(/\.[^.]+$/, "");
  const title = `${cleanTitle} — ${matched.department_name} | NextAI`;
  const description = `Báo cáo ${matched.folder_kind} của ${matched.department_name} (${matched.filename}), cập nhật ${matched.updated_at}. Hỗ trợ xem dạng Docs, tải xuống Word (.docx), Excel (.xlsx), gửi đi và chia sẻ.`;

  return {
    title,
    description,
    alternates: {
      canonical: matched.seo_url,
    },
    openGraph: {
      title,
      description,
      url: matched.seo_url,
      siteName: "NextAI Group OS",
      type: "article",
      locale: "vi_VN",
    },
  };
}

export default async function ReportDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const matched = findDeliverableBySlugOrPath(slug);
  if (!matched) {
    notFound();
  }

  const fileData = readDeliverableFileSafely(matched.seo_slug, { autoMarkRead: true });
  const cfg = getCompanyConfig();
  const departments = (cfg.departments_registry || []).map((d: any) => ({
    department_id: d.id,
    department_name: d.name,
  }));

  return <ReportDetailClient initialFile={fileData} departments={departments} />;
}
