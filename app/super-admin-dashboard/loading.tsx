// Shown while a platform page gathers its data on the server. The layout is rendered on every request (force-dynamic),
// so without this a click on Restaurants or Platform admins showed nothing until the server answered. The sidebar and the
// header are already on screen; a page with a loading screen of its own (Activity) keeps it.
export default function Loading() {
  return (
    <div className="p-4 space-y-4" aria-busy="true">
      <div className="h-8 w-48 rounded-md bg-muted animate-pulse" />
      <div className="h-4 w-72 max-w-full rounded bg-muted animate-pulse" />
      <div className="h-64 rounded-xl bg-muted animate-pulse" />
      <span className="sr-only" role="status">
        Loading
      </span>
    </div>
  );
}
