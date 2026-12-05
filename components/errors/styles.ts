// The classes of the buttons on the error and "not found" pages. A plain module, not exported from HomeLink: that file is
// a client component, and a value imported from one into a server component (the dashboard and receipt 404 pages) is a
// reference, not the string, so the button lost its styling.
export const PRIMARY_BUTTON =
  "inline-flex h-12 items-center justify-center rounded-full bg-copper-700 px-8 text-base font-bold text-white transition-colors hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2";

export const SECONDARY_BUTTON =
  "inline-flex h-12 items-center justify-center rounded-full px-6 text-base font-semibold text-copper-900 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700";
