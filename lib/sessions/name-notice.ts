// Which words the guest's name screen shows, so a name is only shown to the owner if the guest was told it would be
// (docs/plans/next-party-and-write-offs.md, 3.7). Shared by the phone and the server, so it has no server imports.
//
//   (none) "Your friends see it next to your dishes."   names given before PR 6, or by an older page
//   2      "Your friends and the restaurant see it while you are at the table."
//
// The phone sends its version in a header with every request (an older server ignores a header it does not know, so
// a rollback cannot break a page that sends it). The server keeps it on the device with the name, once, when the name
// is given; being let in later never changes it.

export const NAME_NOTICE_HEADER = "X-Name-Notice";

/** The words this build's name screen shows. */
export const NAME_NOTICE_VERSION = 2;

/** The first version whose words tell the guest the restaurant sees the name. */
export const OWNER_SEES_NAMES_FROM = 2;

/** A version from a header, or null when there is none or it is not one. */
export function nameNoticeFrom(value: string | null | undefined): number | null {
  if (!value || !/^\d{1,2}$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return n >= 1 && n <= 32 ? n : null;
}
