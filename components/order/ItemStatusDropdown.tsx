"use client";

import { useState, useTransition } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateItemStatus } from "@/lib/actions/order/actions";
import { ItemStatus } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import toast from "react-hot-toast";

const STATUS_OPTIONS: { value: ItemStatus; label: string }[] = [
  { value: "pending", label: "Not started" },
  { value: "preparing", label: "Preparing" },
  { value: "served", label: "Served" },
];

const TRIGGER_STYLES: Record<ItemStatus, string> = {
  pending: "border-gray-300 bg-gray-50 text-gray-600 hover:bg-gray-100",
  preparing: "border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100",
  served: "border-green-300 bg-green-50 text-green-700 hover:bg-green-100",
};

const DOT_STYLES: Record<ItemStatus, string> = {
  pending: "bg-gray-400",
  preparing: "bg-amber-500",
  served: "bg-green-500",
};

interface ItemStatusDropdownProps {
  orderId: string;
  menuItemId: string;
  sizeId: string;
  initialStatus: ItemStatus;
}

export default function ItemStatusDropdown({
  orderId,
  menuItemId,
  sizeId,
  initialStatus,
}: ItemStatusDropdownProps) {
  const [status, setStatus] = useState<ItemStatus>(initialStatus);
  const [isPending, startTransition] = useTransition();

  const handleChange = (newStatus: ItemStatus) => {
    if (newStatus === status) return;
    const prev = status;
    setStatus(newStatus); // optimistic

    startTransition(async () => {
      const result = await updateItemStatus({
        order_id: orderId,
        menu_item_id: menuItemId,
        size_id: sizeId,
        status: newStatus,
      });
      if (!result.success) {
        setStatus(prev); // revert
        toast.error(result.error ?? "Failed to update status");
      }
    });
  };

  return (
    <Select
      value={status}
      onValueChange={(v) => handleChange(v as ItemStatus)}
      disabled={isPending}
    >
      <SelectTrigger
        className={cn(
          "h-7 w-[130px] text-xs font-medium px-2.5 gap-1.5 rounded-full border",
          TRIGGER_STYLES[status],
          isPending && "opacity-50 pointer-events-none",
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="bg-white dark:bg-gray-950">
        {STATUS_OPTIONS.map((opt) => (
          <SelectItem key={opt.value} value={opt.value} className="text-xs">
            <span className="flex items-center gap-2">
              <span
                className={cn("h-2 w-2 rounded-full", DOT_STYLES[opt.value])}
              />
              {opt.label}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
