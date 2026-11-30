import type { Metadata } from "next";
import { notFound } from "next/navigation";
import ChairmanPortalApp from "@/components/ChairmanPortalApp";
import PortalErrorBoundary from "@/components/PortalErrorBoundary";
import { PORTAL_ROUTES, ROUTE_BY_SLUG } from "@/lib/seo-routes";

export function generateStaticParams() {
  return PORTAL_ROUTES.map((r) => ({ section: r.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ section: string }>;
}): Promise<Metadata> {
  const { section } = await params;
  const route = ROUTE_BY_SLUG[section];
  if (!route) {
    return { title: "Không tìm thấy trang — NextAI Group OS" };
  }
  return {
    title: route.seoTitle,
    description: route.seoDescription,
    alternates: {
      canonical: route.href,
    },
    openGraph: {
      title: route.seoTitle,
      description: route.seoDescription,
      url: route.href,
      siteName: "NextAI Group OS",
      type: "website",
      locale: "vi_VN",
    },
  };
}

export default async function PortalSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const route = ROUTE_BY_SLUG[section];
  if (!route) {
    notFound();
  }

  return (
    <PortalErrorBoundary>
      <ChairmanPortalApp initialTab={route.tab} />
    </PortalErrorBoundary>
  );
}
