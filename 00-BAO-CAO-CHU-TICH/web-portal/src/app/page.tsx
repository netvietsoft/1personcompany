import type { Metadata } from "next";
import ChairmanPortalApp from "@/components/ChairmanPortalApp";
import PortalErrorBoundary from "@/components/PortalErrorBoundary";
import { ROUTE_BY_TAB } from "@/lib/seo-routes";

export const metadata: Metadata = {
  title: ROUTE_BY_TAB.overview.seoTitle,
  description: ROUTE_BY_TAB.overview.seoDescription,
  alternates: {
    canonical: ROUTE_BY_TAB.overview.href,
  },
};

export default function HomePage() {
  return (
    <PortalErrorBoundary>
      <ChairmanPortalApp initialTab="overview" />
    </PortalErrorBoundary>
  );
}
