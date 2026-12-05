import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/owner-nav/page-header";

// The Settings page while it loads: the same width, title and groups as the loaded page (settings-client.tsx), each
// section its name and words on the left and its card of controls on the right, so nothing moves when it arrives.
// The title and group names are real text: they never change.
// The same edges as every other owner page (PageShell), so the title sits in the same place when moving between pages.
// What is inside stops at 1440px, so a setting's words and controls do not drift far apart on a very wide screen.
export const settingsShell = "mx-auto w-full max-w-[110rem] px-4 pb-10 pt-2 sm:px-6 [&>*]:max-w-[90rem]";

const sectionGrid =
  "grid gap-4 py-7 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-10 lg:grid-cols-[16rem_minmax(0,1fr)] xl:grid-cols-[18rem_minmax(0,1fr)] xl:gap-14 2xl:grid-cols-[20rem_minmax(0,1fr)]";

// `fields`: rows of labelled inputs; 0 is the "nothing here yet" note (an icon and two lines, centred), as Payment QR shows.
function SectionSkeleton({ fields, footer = true }: { fields: 0 | 1 | 2; footer?: boolean }) {
  return (
    <div className={sectionGrid}>
      <div>
        <div className="flex items-center gap-2.5">
          <Skeleton className="size-9 rounded-xl" />
          <Skeleton className="h-5 w-32" />
        </div>
        <div className="mt-3.5 space-y-2">
          <Skeleton className="h-3.5 w-full max-w-[16rem]" />
          <Skeleton className="h-3.5 w-11/12 max-w-[15rem]" />
          <Skeleton className="h-3.5 w-1/2 max-w-[8rem]" />
        </div>
      </div>
      <div className="overflow-hidden rounded-2xl border bg-card">
        {fields === 0 ? (
          <div className="flex flex-col items-center p-5 py-8 sm:p-6 sm:py-9">
            <Skeleton className="size-11 rounded-full" />
            <Skeleton className="mt-3 h-4 w-36" />
            <Skeleton className="mt-2 h-3.5 w-72 max-w-full" />
          </div>
        ) : (
          <div className={fields === 2 ? "grid gap-5 p-5 sm:grid-cols-2 sm:p-6" : "p-5 sm:p-6"}>
            {Array.from({ length: fields }, (_, i) => (
              <div key={i} className="space-y-2">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-3.5 w-28" />
              </div>
            ))}
          </div>
        )}
        {footer && (
          <div className="flex items-center justify-between gap-3 border-t bg-muted/40 px-5 py-3 sm:px-6">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-9 w-28" />
          </div>
        )}
      </div>
    </div>
  );
}

function GroupSkeleton({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 className="text-sm font-semibold text-muted-foreground">{label}</h2>
      <div className="mt-3 divide-y divide-border/70 border-t border-border/70">{children}</div>
    </div>
  );
}

export function SettingsSkeleton() {
  return (
    <div className={settingsShell} aria-busy="true">
      <span className="sr-only" role="status">
        Loading settings
      </span>
      <PageHeader rise={false} title="Settings" description="How your restaurant charges, serves and takes orders." />
      <div className="mt-6 space-y-10">
        <GroupSkeleton label="Billing">
          <SectionSkeleton fields={2} />
          <SectionSkeleton fields={0} />
        </GroupSkeleton>
        <GroupSkeleton label="Kitchen">
          <SectionSkeleton fields={1} footer={false} />
        </GroupSkeleton>
      </div>
    </div>
  );
}
