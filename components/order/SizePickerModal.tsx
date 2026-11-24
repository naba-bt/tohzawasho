"use client";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/shadcn-button";
import { MenuSearchResult } from "@/lib/types/order";

interface SizePickerModalProps {
  item: MenuSearchResult | null;
  onSelect: (
    item: MenuSearchResult,
    sizeId: string,
    sizeName: string,
    price: number,
  ) => void;
  onClose: () => void;
}

export default function SizePickerModal({
  item,
  onSelect,
  onClose,
}: SizePickerModalProps) {
  if (!item) return null;

  return (
    <Dialog open={!!item} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-base">{item.name}</DialogTitle>
          <p className="text-sm text-muted-foreground mt-0.5">
            Select a size to add to the order
          </p>
        </DialogHeader>

        <div className="flex flex-col gap-2 mt-2">
          {item.sizes.map((size) => (
            <button
              key={size.id}
              onClick={() =>
                onSelect(item, size.id, size.size_name, size.price)
              }
              className="flex items-center justify-between px-4 py-3 rounded-lg border hover:border-primary hover:bg-primary/5 transition-colors text-left"
            >
              <span className="font-medium text-sm">{size.size_name}</span>
              <span className="text-sm font-semibold text-primary-ink">
                Nu. {size.price.toFixed(2)}
              </span>
            </button>
          ))}
        </div>

        <Button variant="outline" className="mt-2 w-full" onClick={onClose}>
          Cancel
        </Button>
      </DialogContent>
    </Dialog>
  );
}
