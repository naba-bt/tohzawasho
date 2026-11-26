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
  MoreVertical,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  /**
   * What is happening at the table right now: the pending bill total when it is occupied, null when it
   * is free, undefined while that is not known (not loaded yet, or it could not be loaded).
   */
  occupiedTotal?: number | null;
}

function formatNu(amount: number): string {
  return `Nu. ${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

export default function TableCard({
  table,
  isNew = false,
  onDelete,
  onUpdate,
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
  const statusKnown = occupiedTotal !== undefined;

  return (
    <>
      <div className="flex flex-col overflow-hidden rounded-xl border border-border/60 bg-background shadow-sm transition-all duration-200 hover:border-primary/40 hover:shadow-md">
        {/* Card body: the table number (one line even for long names), and what is happening there */}
        <div className="min-h-[4.25rem] px-3 pb-2 pt-3">
          <span
            className="block truncate text-base font-semibold leading-tight"
            title={`Table ${tableNumber}`}
          >
            Table {tableNumber}
          </span>
          {statusKnown && (
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs">
              <span
                aria-hidden
                className={`h-2 w-2 shrink-0 rounded-full ${
                  occupied ? "bg-primary" : "bg-gray-300"
                }`}
              />
              <span
                className={
                  occupied
                    ? "font-medium text-primary-ink"
                    : "text-muted-foreground"
                }
              >
                {occupied ? "Occupied" : "Free"}
              </span>
              {occupied && (
                <span className="text-muted-foreground">
                  {formatNu(occupiedTotal)}
                </span>
              )}
            </p>
          )}
        </div>
        {/* Actions: QR card and Edit are labelled; Delete lives in the More menu */}
        <div className="mt-auto flex items-center gap-1 border-t border-border/60 p-1.5">
          <Button
            variant="ghost"
            size="sm"
            className="h-11 min-w-0 flex-1 gap-1.5 px-2 text-xs md:h-9"
            onClick={handleGenerateQR}
            disabled={isGeneratingQR}
            aria-label={`QR card for table ${tableNumber}`}
          >
            {isGeneratingQR ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <QrCodeIcon className="h-4 w-4" />
            )}
            QR card
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-11 min-w-0 flex-1 gap-1.5 px-2 text-xs md:h-9"
            onClick={() => setIsEditing(true)}
            disabled={isPending}
            aria-label={`Edit table ${tableNumber}`}
          >
            <Pencil className="h-4 w-4" />
            Edit
          </Button>
          {onDelete && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
                  disabled={isPending}
                  aria-label={`More actions for table ${tableNumber}`}
                >
                  {isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <MoreVertical className="h-4 w-4" />
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  className="min-h-11 text-red-600 focus:bg-red-50 focus:text-red-700 md:min-h-0"
                  onSelect={handleDelete}
                >
                  <Trash2 className="h-4 w-4" />
                  Delete table
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={showDeleteConfirm}
        title={`Delete table ${table?.table_number}?`}
        description="The table is removed and its QR stops working. Past orders are kept."
        confirmLabel="Delete"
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
