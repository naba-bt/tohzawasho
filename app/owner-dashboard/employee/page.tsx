"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { Users, Trash2 } from "lucide-react";
import { Waiter } from "@/lib/types/employee";
import { getWaiters, deleteWaiter } from "@/lib/actions/employee/actions";
import { EmployeeLoading } from "@/components/ui/dashboard-loading";
import { EmployeeError } from "@/components/ui/dashboard-error";
import { AddRoleButton } from "@/components/owner-nav/AddRoleButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/shadcn-button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import toast from "react-hot-toast";

const ROLE_LABELS: Record<string, string> = {
  waiter: "Waiter",
  kitchen: "Kitchen",
};

const ROLE_BADGE_CLASS: Record<string, string> = {
  waiter: "bg-primary/10 text-primary border-primary/20",
  kitchen:
    "bg-orange-100 text-orange-700 border-orange-200 dark:bg-orange-900/30 dark:text-orange-400 dark:border-orange-800",
};

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("en-MY", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export default function EmployeePage() {
  const [waiters, setWaiters] = useState<Waiter[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const fetchWaiters = useCallback(async () => {
    setIsLoading(true);
    try {
      setError(null);
      const result = await getWaiters();
      if (result.success && result.waiters) {
        setWaiters(result.waiters);
      } else {
        setError(result.error ?? "Failed to fetch staff");
      }
    } catch {
      setError("Failed to fetch staff");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchWaiters();
  }, [fetchWaiters]);

  const handleDelete = (id: string) => {
    startTransition(async () => {
      const result = await deleteWaiter(id);
      if (result.success) {
        toast.success("Staff account removed");
        setWaiters((prev) => prev.filter((w) => w.id !== id));
      } else {
        toast.error(result.error ?? "Failed to remove staff");
      }
      setConfirmId(null);
    });
  };

  if (isLoading) return <EmployeeLoading />;
  if (error) return <EmployeeError message={error} onRetry={fetchWaiters} />;

  const confirmingWaiter = waiters.find((w) => w.id === confirmId);

  return (
    <div className="p-6 space-y-6">
      {/* Page header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Staff</h1>
          <p className="text-muted-foreground mt-1">
            {waiters.length} account{waiters.length !== 1 ? "s" : ""}
          </p>
        </div>
        <AddRoleButton onCreated={fetchWaiters} />
      </div>

      {/* Table */}
      {waiters.length > 0 ? (
        <div className="rounded-xl border overflow-hidden shadow-sm max-w-4xl">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="text-left font-semibold text-muted-foreground px-6 py-4 w-[45%]">
                  Username
                </th>
                <th className="text-left font-semibold text-muted-foreground px-6 py-4 w-[25%]">
                  Role
                </th>
                <th className="text-left font-semibold text-muted-foreground px-6 py-4 hidden sm:table-cell w-[20%]">
                  Added
                </th>
                <th className="text-right font-semibold text-muted-foreground px-6 py-4 w-[10%]">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {waiters.map((waiter) => (
                <tr
                  key={waiter.id}
                  className="bg-background hover:bg-muted/20 transition-colors"
                >
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                      <div className="h-9 w-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                        <span className="text-xs font-bold text-primary uppercase">
                          {waiter.username.slice(0, 2)}
                        </span>
                      </div>
                      <span className="font-medium">@{waiter.username}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <Badge
                      variant="outline"
                      className={`text-xs px-2.5 py-0.5 ${ROLE_BADGE_CLASS[waiter.role] ?? ""}`}
                    >
                      {ROLE_LABELS[waiter.role] ?? waiter.role}
                    </Badge>
                  </td>
                  <td className="px-6 py-4 text-muted-foreground hidden sm:table-cell">
                    {formatDate(waiter.created_at)}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                      onClick={() => setConfirmId(waiter.id)}
                      disabled={isPending}
                    >
                      <Trash2 className="h-4 w-4" />
                      <span className="sr-only">Remove</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="text-center py-20 rounded-xl border border-dashed max-w-4xl">
          <Users className="h-10 w-10 mx-auto mb-3 text-muted-foreground/40" />
          <h3 className="font-semibold mb-1">No staff accounts yet</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Add a waiter or kitchen account to get started.
          </p>
          <AddRoleButton onCreated={fetchWaiters} />
        </div>
      )}

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={!!(confirmId && confirmingWaiter)}
        title="Remove staff account?"
        description={
          confirmingWaiter
            ? `@${confirmingWaiter.username} will immediately lose access to the app.`
            : undefined
        }
        confirmLabel={isPending ? "Removing..." : "Remove"}
        destructive
        isPending={isPending}
        onConfirm={() => confirmId && handleDelete(confirmId)}
        onCancel={() => setConfirmId(null)}
      />
    </div>
  );
}
