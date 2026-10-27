// Shown while an owner-dashboard page gathers its data on the server (the sidebar and
// header are already on screen), so navigating responds at once.
export default function Loading() {
  return (
    <div className="p-4 space-y-4" aria-busy="true">
      <div className="h-8 w-48 rounded-md bg-muted animate-pulse" />
      <div className="h-4 w-72 max-w-full rounded bg-muted animate-pulse" />
      <div className="h-64 rounded-xl bg-muted animate-pulse" />
    </div>
  );
}
