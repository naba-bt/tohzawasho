// The visit this browser tab was in (docs/plans/next-party-and-write-offs.md, 3.8; PR 7).
//
// A tab that was let in to a table keeps the visit's id in its OWN sessionStorage (not the cookie, which every tab of
// the browser shares), and sends it with every read of that table. When the server answers that this visit ended, the
// tab leaves for the restaurant's view-only menu. A tab with no note (a fresh scan, a new tab) is a new visitor.
// The rules are pure, so they are tested without a browser; the storage calls never throw (private mode, blocked
// storage: the tab then just behaves like a fresh entry).

export type VisitNote = { tableId: string; visitId: string };

/** Shown once on the restaurant's menu after the tab left a table: "Your visit at Table 1 has ended." Only on THAT
 *  restaurant's menu: the same tab opening another restaurant's menu later is not told about a table there. */
export type LeftNote = { tableNumber: string; businessId: string };

const VISIT_KEY = "tzs-visit";
const LEFT_KEY = "tzs-visit-ended";

/** The visit id to send when reading this table: only the visit this tab recorded at this same table. */
export function visitToSend(note: VisitNote | null, tableId: string): string | null {
  return note && note.tableId === tableId ? note.visitId : null;
}

/** What the tab records after a read: the visit it is now let in to at this table, or nothing new. */
export function visitToRecord(view: { state: string; tableId?: string; visitId?: string } | undefined, tableId: string): VisitNote | null {
  if (!view || view.state !== "member" || !view.visitId || view.tableId !== tableId) return null;
  return { tableId, visitId: view.visitId };
}

/** Where the tab goes when its visit ended: the restaurant's menu, view only. */
export const restaurantMenuPath = (businessId: string) => `/menu/${encodeURIComponent(businessId)}`;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function read<T>(store: Store | null, key: string, ok: (v: unknown) => v is T): T | null {
  try {
    const raw = store?.getItem(key);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return ok(value) ? value : null;
  } catch {
    return null;
  }
}

function write(store: Store | null, key: string, value: unknown | null): void {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, JSON.stringify(value));
  } catch {
    // storage blocked: the tab behaves like a fresh entry
  }
}

const isVisitNote = (v: unknown): v is VisitNote =>
  !!v && typeof v === "object" && typeof (v as VisitNote).tableId === "string" && typeof (v as VisitNote).visitId === "string";
const isLeftNote = (v: unknown): v is LeftNote =>
  !!v && typeof v === "object" && typeof (v as LeftNote).tableNumber === "string" && typeof (v as LeftNote).businessId === "string";

/** The note to show on this restaurant's menu, if the tab left one of this restaurant's tables. */
export const leftNoteFor = (note: LeftNote | null, businessId: string): LeftNote | null =>
  note && note.businessId === businessId ? note : null;

export const browserTabStore = (): Store | null => {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
};

// The tables this tab has left, so that BACK (or forward, or a page restored from the browser's memory) to a table page it
// already left does not bring the live table back. Typing or scanning the table's link again is a new visit: it forgets
// the table (the browser tells the two apart: the page was reached by "back_forward", or by "navigate"/"reload").
const LEFT_TABLES_KEY = "tzs-left-tables";
export type LeftTable = { businessId: string; tableNumber: string };
type LeftTables = Record<string, LeftTable>;

const isLeftTables = (v: unknown): v is LeftTables =>
  !!v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.values(v as object).every(
    (e) => !!e && typeof e === "object" && typeof (e as LeftTable).businessId === "string" && typeof (e as LeftTable).tableNumber === "string",
  );

const loadLeftTables = (store: Store | null): LeftTables => read(store, LEFT_TABLES_KEY, isLeftTables) ?? {};

export function rememberLeftTable(store: Store | null, tableId: string, left: LeftTable): void {
  write(store, LEFT_TABLES_KEY, { ...loadLeftTables(store), [tableId]: left });
}

export const leftTableFor = (store: Store | null, tableId: string): LeftTable | null => loadLeftTables(store)[tableId] ?? null;

export function forgetLeftTable(store: Store | null, tableId: string): void {
  const all = loadLeftTables(store);
  if (!(tableId in all)) return;
  const rest = { ...all };
  delete rest[tableId];
  write(store, LEFT_TABLES_KEY, Object.keys(rest).length ? rest : null);
}

/**
 * Whether this page reached a table the tab already left by going BACK or FORWARD (or was restored from the browser's
 * memory): then it leaves again at once. A page reached any other way ("navigate": a typed or scanned link, "reload")
 * is a new visit, as before, so the table is forgotten there.
 */
export function returnedToLeftTable(input: { navigation: string | undefined; restored?: boolean; left: LeftTable | null }): LeftTable | null {
  if (!input.left) return null;
  return input.navigation === "back_forward" || input.restored ? input.left : null;
}

/**
 * How this page was reached ("navigate", "reload", "back_forward", "prerender"), or undefined where the browser does not say.
 *
 * Careful: this describes how the DOCUMENT was first loaded, not the latest move inside it. A table page reached by a
 * client-side Next <Link> or router.push from a document that was itself opened by Back would read as "back_forward" and
 * wrongly leave. Nothing does that today (the one in-app link to a table page is a plain <a>, a real navigation); a later
 * change that links to a table page client-side must not rely on this.
 */
export const navigationType = (): string | undefined => {
  try {
    const entry = typeof performance === "undefined" ? undefined : (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined);
    return entry?.type;
  } catch {
    return undefined;
  }
};

export const loadVisit = (store: Store | null) => read(store, VISIT_KEY, isVisitNote);
export const saveVisit = (store: Store | null, note: VisitNote) => write(store, VISIT_KEY, note);
export const forgetVisit = (store: Store | null) => write(store, VISIT_KEY, null);
export const loadLeftNote = (store: Store | null) => read(store, LEFT_KEY, isLeftNote);
export const saveLeftNote = (store: Store | null, note: LeftNote) => write(store, LEFT_KEY, note);
export const forgetLeftNote = (store: Store | null) => write(store, LEFT_KEY, null);
