// Natural ordering for table numbers: 1, 2, 3 ... 10, 11 (not 1, 10, 11, 2),
// and "A2" before "A10". The database column is text, so ORDER BY would sort
// it character by character.
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function compareTableNumbers(a: string | number, b: string | number): number {
  return collator.compare(String(a), String(b));
}
