"use client";

// A platform screen crashed. It renders inside the dashboard layout, so the sidebar stays on screen
// (components/errors/ErrorScreen.tsx). The Activity page has its own, one level down.
import ErrorScreen from "@/components/errors/ErrorScreen";

export default function PlatformError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <ErrorScreen error={error} retry={retry} variant="panel" />;
}
