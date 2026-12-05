// The heading of a section on the Orders page: the title and how many, in the normal heading colour. 17px and bold (700),
// so it stands apart from the table names (semibold, 15 to 16px) under it as well as sitting below the page title (24px).
/** What a section says when it has nothing in it, under its heading, so every section keeps its place on the page. */
export function SectionEmpty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed px-4 py-5 text-center text-sm text-muted-foreground">{children}</p>;
}

export default function SectionHeading({
  title,
  count,
  detail,
}: {
  title: string;
  count?: number;
  /** A short line of figures after the title, such as "11 tables, 15 dishes". */
  detail?: string;
}) {
  return (
    <h2 className="mb-3.5 flex items-center gap-2 font-heading text-[1.0625rem] font-bold">
      {title}
      {count !== undefined && (
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">{count}</span>
      )}
      {detail && <span className="text-xs font-normal tabular-nums text-muted-foreground">{detail}</span>}
    </h2>
  );
}
