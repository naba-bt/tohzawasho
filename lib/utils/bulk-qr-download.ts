// Downloads the QR card of every table in one ZIP, so they can be printed together instead of one by one.
// Each card is made exactly as the single "QR card" dialog makes it.

import { generateTableQRCodeWithTemplate } from "@/lib/actions/table/actions";
import { generateQRCodeTemplate } from "@/lib/utils/qr-template-generator";
import { buildZip, dataUrlToBytes, type ZipFile } from "@/lib/utils/zip";

// A file name that is safe on every system: "T 1/2" becomes "T 1-2".
function fileSafe(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").trim();
  return cleaned || "table";
}

export interface BulkQrResult {
  done: number;
  failed: string[]; // table numbers whose card could not be made
}

export async function downloadAllQrCards(
  tables: Array<{ id: string; table_number: string }>,
  onProgress?: (done: number, total: number) => void,
): Promise<BulkQrResult> {
  const files: Array<ZipFile | null> = new Array(tables.length).fill(null);
  const failed: string[] = [];
  let finished = 0;
  let next = 0;

  // A few cards at a time: quicker than one by one, kinder to the server than all at once.
  const worker = async () => {
    while (next < tables.length) {
      const index = next++;
      const table = tables[index];
      try {
        const result = await generateTableQRCodeWithTemplate(table.id);
        if (!result.success || !result.qrCodeDataUrl || !result.menuUrl) throw new Error(result.error);
        const card = await generateQRCodeTemplate({
          restaurantName: result.restaurantName || "Restaurant",
          tableNumber: table.table_number,
          qrCodeDataUrl: result.qrCodeDataUrl,
          menuUrl: result.menuUrl,
          logoUrl: result.logoUrl,
          style: result.style,
          gstRate: result.gstRate,
          serviceChargeRate: result.serviceChargeRate,
        });
        files[index] = { name: `${fileSafe(table.table_number)}-menu-qr-card.png`, data: dataUrlToBytes(card) };
      } catch (error) {
        console.error("QR card failed for table", table.table_number, error);
        failed.push(table.table_number);
      }
      onProgress?.(++finished, tables.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, tables.length) }, worker));

  // Two tables can end up with the same safe name; the second gets a number.
  const seen = new Map<string, number>();
  const ready: ZipFile[] = [];
  for (const file of files) {
    if (!file) continue;
    // Windows and macOS treat T1 and t1 as the same file, so compare without case
    const key = file.name.toLowerCase();
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    ready.push(count === 0 ? file : { ...file, name: file.name.replace(/\.png$/, `-${count + 1}.png`) });
  }
  if (ready.length === 0) return { done: 0, failed };

  const blob = new Blob([buildZip(ready)], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "qr-cards.zip";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { done: ready.length, failed };
}
