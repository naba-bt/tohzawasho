// lib/audit/diff.ts
// What actually changed between two versions of a record, in the shape `changes` stores:
// { price: { from: 120, to: 140 } }. A field that did not change is left out, so "saved with no change" records nothing.
// Pure.

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a == null && b == null) return true; // null and undefined are both "no value"
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
};

/**
 * Compare `before` and `after` on `fields` only. A field missing from `before` counts as "no value" (a create); a field
 * missing from `after` counts as "no value" (a delete). Returns {} when nothing changed; callers write no event then.
 */
export function diffChanges(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  fields: readonly string[],
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of fields) {
    const from = before?.[field] ?? null;
    const to = after?.[field] ?? null;
    if (!same(from, to)) out[field] = { from, to };
  }
  return out;
}

export const hasChanges = (changes: Record<string, unknown>): boolean => Object.keys(changes).length > 0;
