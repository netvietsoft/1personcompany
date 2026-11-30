import type { Metadata } from "next";
import { notFound } from "next/navigation";
import ChairmanPortalApp from "@/components/ChairmanPortalApp";
import PortalErrorBoundary from "@/components/PortalErrorBoundary";
import { ROUTE_BY_TAB, parsePortalSlugPath } from "@/lib/seo-routes";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const parsed = parsePortalSlugPath(slug);
  if (!parsed.valid) {
    return { title: "Không tìm thấy trang — NextAI Group OS" };
  }
  const route = ROUTE_BY_TAB[parsed.tab];
  let title = route.seoTitle;
  if (parsed.workTaskSlug) {
    title = `Nhiệm vụ ${parsed.workTaskSlug.toUpperCase()} — ${route.seoTitle}`;
  } else if (parsed.workDeptSlug && parsed.workDeptView === "reports") {
    title = `Báo cáo nhân viên (${parsed.workDeptSlug}) — ${route.seoTitle}`;
  } else if (parsed.workDeptSlug) {
    title = `Phòng ban (${parsed.workDeptSlug}) — ${route.seoTitle}`;
  } else if (parsed.chairmanReportCategory) {
    title = `Báo cáo Chủ tịch (${parsed.chairmanReportCategory}) — ${route.seoTitle}`;
  }

  return {
    title,
    description: route.seoDescription,
    alternates: { canonical: parsed.canonicalHref },
    openGraph: {
      title,
      description: route.seoDescription,
      url: parsed.canonicalHref,
      siteName: "NextAI Group OS",
      type: "website",
      locale: "vi_VN",
    },
  };
}

export default async function PortalCatchAllPage({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const { slug } = await params;
  const parsed = parsePortalSlugPath(slug);
  if (!parsed.valid) {
    notFound();
  }

  return (
    <PortalErrorBoundary>
      <ChairmanPortalApp initialTab={parsed.tab} initialRoute={parsed} />
    </PortalErrorBoundary>
  );
}
