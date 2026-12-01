// components/table/tableCard.tsx - COMPLETE FILE WITH TEMPLATE SUPPORT
"use client";

import { useState, useTransition } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/shadcn-button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Pencil,
  Trash2,
  QrCode as QrCodeIcon,
  Download,
  Loader2,
} from "lucide-react";
import { RestaurantTable } from "@/lib/types/table-management";
import {
  createTable,
  updateTable,
  deleteTable,
  replaceTableQR,
  generateTableQRCodeWithTemplate,
} from "@/lib/actions/table/actions";
import {
  generateQRCodeTemplate,
  QRTemplateData,
} from "@/lib/utils/qr-template-generator";
import FloatingLabelInput from "@/components/floating-label-input";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import toast from "react-hot-toast";

interface TableCardProps {
  table?: RestaurantTable;
  isNew?: boolean;
  onDelete?: (id: string) => void;
  onUpdate?: () => void;
  /** When given, Edit calls this (the page opens its dialog) instead of turning the card into a form. */
  onEdit?: (table: RestaurantTable) => void;
  /**
   * The pending bill total when the table is occupied, null when it is free, undefined while that is not
   * known. It is not shown on the card; it is used to warn before deleting a table that is in use.
   */
  occupiedTotal?: number | null;
}

function formatNu(amount: number): string {
  return `Nu. ${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

// A table from above: a tabletop with a lighter edge, two chairs on each long side. Each chair
// has a seat and a backrest, and a small gap to the table, which is what makes it read as a chair.
function TableDrawing() {
  const chair = (x: number, y: number, w: number, h: number, back: { x: number; y: number; w: number; h: number }) => (
    <g key={`${x}-${y}`}>
      <rect x={x} y={y} width={w} height={h} rx={3} fill="currentColor" fillOpacity={0.3} />
      <rect x={back.x} y={back.y} width={back.w} height={back.h} rx={1.5} fill="currentColor" fillOpacity={0.6} />
    </g>
  );
  return (
    <svg viewBox="0 0 160 84" className="block h-auto w-full" aria-hidden focusable="false">
      <rect x={22} y={18} width={116} height={48} rx={10} fill="currentColor" fillOpacity={0.13} stroke="currentColor" strokeOpacity={0.4} />
      <rect x={26} y={22} width={108} height={40} rx={7} fill="none" className="stroke-background" strokeOpacity={0.7} />
      {/* top and bottom chairs: the backrest is on the outside */}
      {[38, 98].map((x) => chair(x, 5, 24, 10, { x, y: 2, w: 24, h: 3 }))}
      {[38, 98].map((x) => chair(x, 69, 24, 10, { x, y: 79, w: 24, h: 3 }))}
    </svg>
  );
}

export default function TableCard({
  table,
  isNew = false,
  onDelete,
  onUpdate,
  onEdit,
  occupiedTotal,
}: TableCardProps) {
  const [isEditing, setIsEditing] = useState(isNew);
  const [tableNumber, setTableNumber] = useState(table?.table_number || "");
  const [showQR, setShowQR] = useState(false);
  const [qrCodeData, setQrCodeData] = useState<{
    dataUrl: string;
    menuUrl: string;
  } | null>(null);
  const [templateDataUrl, setTemplateDataUrl] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isGeneratingQR, setIsGeneratingQR] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false);

  const handleSave = () => {
    if (!tableNumber.trim()) {
      toast.error("Table number is required");
      return;
    }

    startTransition(async () => {
      try {
        let result;

        if (isNew) {
          result = await createTable({
            table_number: tableNumber.trim(),
            is_active: true,
          });
        } else if (table) {
          result = await updateTable(table.id, {
            table_number: tableNumber.trim(),
          });
        }

        if (result?.success) {
          toast.success(
            isNew ? "Table added" : "Table updated",
          );
          setIsEditing(false);
          onUpdate?.();
        } else {
          toast.error(result?.error || "Failed to save table");
        }
      } catch (error) {
        console.error("Error saving table:", error);
        toast.error("Failed to save table");
      }
    });
  };

  const handleCancel = () => {
    setTableNumber(table?.table_number || "");
    setIsEditing(false);
    if (isNew) {
      onUpdate?.();
    }
  };

  const handleDelete = () => {
    if (!table) return;
    setShowDeleteConfirm(true);
  };

  const handleConfirmDelete = () => {
    if (!table) return;
    setShowDeleteConfirm(false);
    startTransition(async () => {
      try {
        const result = await deleteTable(table.id);
        if (result.success) {
          toast.success("Table deleted");
          onDelete?.(table.id);
        } else {
          toast.error(result.error || "Failed to delete table");
        }
      } catch (error) {
        console.error("Error deleting table:", error);
        toast.error("Failed to delete table");
      }
    });
  };

  const handleConfirmReplaceQR = () => {
    if (!table) return;
    startTransition(async () => {
      const result = await replaceTableQR(table.id);
      setShowReplaceConfirm(false);
      if (result.success) {
        toast.success("QR replaced. The old QR no longer works.");
        await handleGenerateQR();
      } else {
        toast.error(result.error || "Failed to replace QR");
      }
    });
  };

  const handleGenerateQR = async () => {
    if (!table) return;

    setIsGeneratingQR(true);
    try {
      // Use the new template-enabled function
      const result = await generateTableQRCodeWithTemplate(table.id);
      if (
        result.success &&
        result.qrCodeDataUrl &&
        result.menuUrl &&
        result.restaurantName
      ) {
        setQrCodeData({
          dataUrl: result.qrCodeDataUrl,
          menuUrl: result.menuUrl,
        });

        // Generate the beautiful template
        const templateData: QRTemplateData = {
          restaurantName: result.restaurantName || "Default Restaurant Name",
          tableNumber: table.table_number,
          qrCodeDataUrl: result.qrCodeDataUrl,
          menuUrl: result.menuUrl,
          logoUrl: result.logoUrl,
          style: result.style,
          gstRate: result.gstRate,
          serviceChargeRate: result.serviceChargeRate,
        };

        // console.log("Template data being passed:", templateData);

        try {
          const templateUrl = await generateQRCodeTemplate(templateData);
          setTemplateDataUrl(templateUrl);
        } catch (templateError) {
          console.error("Error generating template:", templateError);
          toast.error("QR generated but template creation failed");
        }

        setShowQR(true);
      } else {
        toast.error(result.error || "Failed to generate QR code");
      }
    } catch (error) {
      console.error("Error generating QR code:", error);
      toast.error("Failed to generate QR code");
    } finally {
      setIsGeneratingQR(false);
    }
  };

  const handleDownloadQR = () => {
    if (!table) return;

    try {
      const link = document.createElement("a");

      // Use template if available, otherwise fall back to basic QR
      if (templateDataUrl) {
        link.download = `${table.table_number}-menu-qr-card.png`;
        link.href = templateDataUrl;
        toast.success("QR code card downloaded successfully!");
      } else if (qrCodeData) {
        link.download = `table-${table.table_number}-qr-code.png`;
        link.href = qrCodeData.dataUrl;
        toast.success("QR code downloaded successfully");
      } else {
        toast.error("No QR code available to download");
        return;
      }

      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (error) {
      console.error("Error downloading QR code:", error);
      toast.error("Failed to download QR code");
    }
  };

  if (isEditing) {
    return (
      <div className={isNew ? undefined : "col-span-full"}>
        <Card className="rounded-xl p-4 shadow-md w-full">
          <div className="flex flex-col gap-4">
            <FloatingLabelInput
              label="Table number"
              autoFocus
              value={tableNumber}
              onChange={(e) => setTableNumber(e.target.value)}
            />
            <div className="flex justify-end items-center gap-2 w-full">
              <Button
                variant="outline"
                className="border-primary text-primary-ink w-20"
                onClick={handleCancel}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button
                variant="default"
                className="bg-primary-strong text-white w-20"
                onClick={handleSave}
                disabled={isPending}
              >
                {isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  "Save"
                )}
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  const occupied = typeof occupiedTotal === "number";
  // The name on the card follows the table prop, so a rename made in the dialog shows at once; the draft above is
  // only for the inline editor.
  const shownNumber = table?.table_number ?? tableNumber;

  return (
    <>
      <div className="group flex flex-col overflow-hidden rounded-xl border border-border/60 bg-background shadow-sm transition-all duration-200 hover:border-primary/40 hover:shadow-md">
        {/* The table seen from above, with its name on the tabletop. Whether it is in use is on the Orders page. */}
        <div className="px-3 pb-2 pt-3" title={`Table ${shownNumber}`}>
          <div className="relative mx-auto w-full max-w-[11rem] text-primary">
            <TableDrawing />
            <span className="absolute left-1/2 top-1/2 max-w-[66%] -translate-x-1/2 -translate-y-1/2 truncate text-[15px] font-semibold tracking-tight text-primary-ink">
              Table {shownNumber}
            </span>
          </div>
        </div>
        {/* Three icon buttons, each named for a screen reader and on hover. QR card is the one people come for. */}
        <div className="mt-auto grid grid-cols-3 items-center gap-1 border-t border-border/60 p-1.5">
          <Button
            variant="ghost"
            size="sm"
            className="h-11 w-full px-2 py-0 text-foreground/75 md:h-9"
            onClick={handleGenerateQR}
            disabled={isGeneratingQR}
            aria-label={`QR card for table ${shownNumber}`}
            title="QR card"
          >
            {isGeneratingQR ? <Loader2 className="h-[1.125rem] w-[1.125rem] animate-spin" /> : <QrCodeIcon className="h-[1.125rem] w-[1.125rem]" />}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-11 w-full px-2 py-0 text-foreground/75 md:h-9"
            onClick={() => (onEdit && table ? onEdit(table) : setIsEditing(true))}
            disabled={isPending}
            aria-label={`Edit table ${shownNumber}`}
            title="Edit"
          >
            <Pencil className="h-[1.125rem] w-[1.125rem]" />
          </Button>
          {onDelete ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-11 w-full px-2 py-0 text-muted-foreground hover:bg-red-50 hover:text-red-600 md:h-9"
              disabled={isPending}
              onClick={handleDelete}
              aria-label={`Delete table ${shownNumber}`}
              title="Delete"
            >
              {isPending ? <Loader2 className="h-[1.125rem] w-[1.125rem] animate-spin" /> : <Trash2 className="h-[1.125rem] w-[1.125rem]" />}
            </Button>
          ) : (
            <span />
          )}
        </div>
      </div>

      <ConfirmDialog
        open={showDeleteConfirm}
        title={occupied ? `Table ${table?.table_number} is in use` : `Delete table ${table?.table_number}?`}
        description={
          occupied
            ? `Table ${table?.table_number} has an open bill of ${formatNu(occupiedTotal)}. It can be deleted once the bill is paid.`
            : `Table ${table?.table_number} will be removed and its QR will stop working. Past orders are kept.`
        }
        confirmLabel="Delete"
        cancelLabel={occupied ? "Got it" : "Cancel"}
        hideConfirm={occupied}
        destructive
        isPending={isPending}
        onConfirm={handleConfirmDelete}
        onCancel={() => setShowDeleteConfirm(false)}
      />

      <Dialog open={showQR} onOpenChange={setShowQR}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Table {table?.table_number} QR card</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col items-center space-y-4 py-4">
            {qrCodeData ? (
              <>
                {/* Template Preview */}
                {templateDataUrl ? (
                  <div className="flex items-center justify-center border rounded-lg bg-white p-4">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={templateDataUrl}
                      alt={`QR Code Card for Table ${table?.table_number}`}
                      className="max-w-full max-h-96 object-contain"
                      style={{ maxWidth: "300px" }}
                    />
                  </div>
                ) : (
                  // Fallback to basic QR if template failed
                  <div className="w-64 h-64 flex items-center justify-center border rounded-lg">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrCodeData.dataUrl}
                      alt={`QR Code for Table ${table?.table_number}`}
                      className="w-full h-full object-contain"
                    />
                  </div>
                )}

                <div className="flex justify-center w-full">
                  <Button
                    variant="outline"
                    className="flex-1"
                    onClick={handleDownloadQR}
                  >
                    <Download className="h-4 w-4 mr-2" />
                    Download QR card
                  </Button>
                </div>
                {showReplaceConfirm ? (
                  <div className="w-full rounded-lg border border-destructive/40 p-3 text-center space-y-3">
                    <p className="text-sm text-muted-foreground">
                      A new QR is issued and the printed one stops working. Use
                      this if a sticker was lost or misused.
                    </p>
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        className="flex-1"
                        onClick={() => setShowReplaceConfirm(false)}
                        disabled={isPending}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="destructive"
                        className="flex-1"
                        onClick={handleConfirmReplaceQR}
                        disabled={isPending}
                      >
                        {isPending ? "Please wait..." : "Replace QR"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setShowReplaceConfirm(true)}
                    disabled={isPending}
                  >
                    Replace QR
                  </Button>
                )}
              </>
            ) : (
              <div className="w-64 h-64 bg-muted flex items-center justify-center">
                <QrCodeIcon className="w-32 h-32 text-muted-foreground" />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
