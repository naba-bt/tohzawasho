// How long an Undo can be asked for (audit F11, issue #117). A screen offers its Undo button for UNDO_MS; the server
// accepts the request for that long plus a grace period for the request to travel, and refuses it after that. Before
// this the limit existed only in the browser, so an Undo request sent minutes later still worked.

/** How long a station or serve screen offers Undo: long enough to catch a wrong tap, short enough not to pile up. */
export const UNDO_MS = 5_000;
/** Extra time the server allows for the request to reach it (a slow phone connection). */
export const UNDO_GRACE_MS = 5_000;
export const UNDO_SERVER_SECONDS = (UNDO_MS + UNDO_GRACE_MS) / 1000;

export const TOO_LATE_TO_UNDO = "It is too late to undo that.";
export const ALREADY_MOVED_ON = "Those dishes have already moved on, so there is nothing to undo.";

/** A Postgres timestamp as text ("2026-11-25 12:34:56.123456+00"): the identity of the press an Undo belongs to. */
export const PRESS_STAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
