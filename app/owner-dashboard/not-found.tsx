// A page the restaurant screens could not show (see components/errors/SegmentNotFound.tsx). Staff are sent on to the
// order page by the proxy.
import SegmentNotFound from "@/components/errors/SegmentNotFound";
import { RESTAURANT_HOME } from "@/lib/auth/routing";

export default function OwnerNotFound() {
  return <SegmentNotFound homeHref={RESTAURANT_HOME} homeLabel="Back to the dashboard" />;
}
