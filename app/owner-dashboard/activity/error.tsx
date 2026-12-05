"use client";

// The Activity page crashed. It says only that it could not load, never why (docs/plans/audit-logging.md, 9.1).
export default function ActivityError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center gap-3 px-6 py-16 text-center">
      <h1 className="text-xl font-semibold">Could not load activity</h1>
      <p className="text-sm text-muted-foreground">Nothing was changed. Try again in a moment.</p>
      <button type="button" onClick={reset} className="h-10 rounded-md border px-4 text-sm font-medium hover:bg-muted">
        Try again
      </button>
    </div>
  );
}
