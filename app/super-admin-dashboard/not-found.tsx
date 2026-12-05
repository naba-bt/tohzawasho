// A page the platform screens could not show (see components/errors/SegmentNotFound.tsx).
import SegmentNotFound from "@/components/errors/SegmentNotFound";
import { PLATFORM_HOME } from "@/lib/auth/routing";

export default function PlatformNotFound() {
  return <SegmentNotFound homeHref={PLATFORM_HOME} homeLabel="Back to the dashboard" />;
}
