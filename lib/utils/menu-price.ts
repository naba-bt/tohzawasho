// One price format for the menu and the order screens:
//   Nu. 150          a single price
//   Nu. 150–200      a range across sizes
//   Small Nu. 150    a size with its price
// Whole amounts drop the decimals; amounts with paise keep two ("Nu. 150.50").

function amount(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function formatNu(value: number): string {
  return `Nu. ${amount(value)}`;
}

export function formatPriceRange(values: number[]): string {
  if (values.length === 0) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  return min === max ? formatNu(min) : `Nu. ${amount(min)}–${amount(max)}`;
}

export function formatSizePrice(sizeName: string, value: number): string {
  return `${sizeName} ${formatNu(value)}`;
}
