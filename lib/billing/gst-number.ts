// The restaurant's GST registration number ("GST No"), typed by the owner in Settings and printed on the bill.
// Pure, so the settings form, the server action and the tests all use the same rule.
//
// No country format is enforced on purpose: the number is printed as typed, and a wrong format is the owner's to
// notice. What is refused is anything that does not belong in a number (so nothing odd is printed or stored).

export const GST_NUMBER_MAX_LENGTH = 30;

/** Letters, digits, and the separators a registration number is written with: space - / . */
const ALLOWED = /^[A-Za-z0-9][A-Za-z0-9 \-/.]*$/;

export type GstNumberResult = { ok: true; value: string | null } | { ok: false; error: string };

/**
 * What the owner typed, cleaned up: surrounding and doubled spaces removed, and an empty field becomes null
 * ("no GST number", nothing is printed). Anything else must fit the rule above.
 */
export function normalizeGstNumber(input: string | null | undefined): GstNumberResult {
  const text = (input ?? "").replace(/\s+/g, " ").trim();
  if (text === "") return { ok: true, value: null };
  if (text.length > GST_NUMBER_MAX_LENGTH) {
    return { ok: false, error: `GST No can have at most ${GST_NUMBER_MAX_LENGTH} characters` };
  }
  if (!ALLOWED.test(text)) {
    return { ok: false, error: "GST No can use letters, numbers, spaces and - / . only" };
  }
  return { ok: true, value: text };
}
