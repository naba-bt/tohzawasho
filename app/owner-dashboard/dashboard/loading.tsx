import { Card, CardContent, CardHeader } from "@/components/ui/card";

// Shown while the server gathers today's numbers (the sidebar and header are already
// on screen), so navigating to the dashboard responds at once.
export default function DashboardLoading() {
  return (
    <div className="flex flex-col gap-4 p-2 sm:p-4 pt-0" aria-busy="true">
      <div className="h-9 w-40 rounded-md bg-muted animate-pulse" />
      <div className="h-9 w-72 max-w-full rounded-md bg-muted animate-pulse" />
      <div className="grid gap-3 sm:gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Card key={i}>
            <CardHeader className="pb-2">
              <div className="h-4 w-24 rounded bg-muted animate-pulse" />
            </CardHeader>
            <CardContent>
              <div className="h-7 w-32 rounded bg-muted animate-pulse" />
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="h-64 rounded-xl bg-muted animate-pulse" />
    </div>
  );
}
