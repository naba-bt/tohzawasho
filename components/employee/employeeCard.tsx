"use client";

import React, { useState, useTransition } from "react";
import { Trash2, User } from "lucide-react";
import { Button } from "../ui/shadcn-button";
import { Card } from "../ui/card";
import { Badge } from "../ui/badge";
import { Waiter } from "@/lib/types/employee";
import { deleteWaiter } from "@/lib/actions/employee/actions";
import toast from "react-hot-toast";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

const ROLE_LABELS: Record<string, string> = {
  waiter: "Waiter",
  kitchen: "Kitchen",
  bar: "Bar",
};

const ROLE_BADGE_VARIANT: Record<string, "default" | "secondary" | "outline"> =
  {
    waiter: "default",
    kitchen: "secondary",
    bar: "outline",
  };

// â”€â”€ Existing staff display card â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
interface EmployeeCardProps {
  waiter: Waiter;
  onDeleted: (id: string) => void;
}

export default function EmployeeCard({ waiter, onDeleted }: EmployeeCardProps) {
  const [isPending, startTransition] = useTransition();
  const [showConfirm, setShowConfirm] = useState(false);

  const handleDelete = () => {
    startTransition(async () => {
      const result = await deleteWaiter(waiter.id);
      if (result.success) {
        toast.success("Employee removed");
        onDeleted(waiter.id);
      } else {
        toast.error(result.error ?? "Failed to remove employee");
      }
      setShowConfirm(false);
    });
  };

  return (
    <>
      <Card className="w-full bg-background shadow-sm">
        <div className="p-4 flex items-center gap-3">
          <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center shrink-0">
            <User className="h-5 w-5 text-muted-foreground" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <p className="font-semibold text-sm">{waiter.username}</p>
              <Badge
                variant={ROLE_BADGE_VARIANT[waiter.role] ?? "outline"}
                className="text-xs"
              >
                {ROLE_LABELS[waiter.role] ?? waiter.role}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Login: {waiter.username}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10 shrink-0"
            onClick={() => setShowConfirm(true)}
            disabled={isPending}
          >
            <Trash2 className="h-4 w-4" />
            <span className="sr-only">Remove</span>
          </Button>
        </div>
      </Card>

      <ConfirmDialog
        open={showConfirm}
        title="Remove employee?"
        description={`@${waiter.username} will lose access to the app.`}
        confirmLabel="Remove"
        destructive
        isPending={isPending}
        onConfirm={handleDelete}
        onCancel={() => setShowConfirm(false)}
      />
    </>
  );
}
