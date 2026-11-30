import ChairmanPortalApp from "@/components/ChairmanPortalApp";
import PortalErrorBoundary from "@/components/PortalErrorBoundary";

export default function HomePage() {
  return (
    <PortalErrorBoundary>
      <ChairmanPortalApp />
    </PortalErrorBoundary>
  );
}
