"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Users, Trash2, Pencil } from "lucide-react";
import { StaffRole, Waiter } from "@/lib/types/employee";
import { getWaiters, deleteWaiter } from "@/lib/actions/employee/actions";
import EditEmployeeModal from "@/components/employee/EditEmployeeModal";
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
  bar: "Bar",
};

const ROLE_BADGE_CLASS: Record<string, string> = {
  waiter:
    "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-900/30 dark:text-sky-400 dark:border-sky-800",
  kitchen:
    "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-800",
  bar:
    "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-900/30 dark:text-violet-400 dark:border-violet-800",
};

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("en-MY", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export default function EmployeeClient({
  initialWaiters,
  creatableRoles,
}: {
  /** Loaded on the server; null makes the page fetch them itself. */
  initialWaiters: Waiter[] | null;
  /** The roles the owner can give right now (the server decides; `bar` is off until it is safe). */
  creatableRoles: StaffRole[];
}) {
  const [waiters, setWaiters] = useState<Waiter[]>(initialWaiters ?? []);
  const [isLoading, setIsLoading] = useState(initialWaiters === null);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editingWaiter, setEditingWaiter] = useState<Waiter | null>(null);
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

  // The server already supplied the staff list, so only fetch when it did not.
  const hasInitialData = useRef(initialWaiters !== null);
  useEffect(() => {
    if (hasInitialData.current) {
      hasInitialData.current = false;
      return;
    }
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
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight">
            Employee Management
          </h1>
          <p className="text-muted-foreground">Manage your business staff</p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <div className="inline-flex items-center gap-1.5 h-9 rounded-md bg-green-50 border border-green-200 px-3 text-sm font-medium text-green-700 dark:bg-green-900/20 dark:border-green-800 dark:text-green-400">
            <span className="h-2 w-2 rounded-full bg-green-500 shrink-0" />
            <Users className="h-3.5 w-3.5" />
            {waiters.length} {waiters.length !== 1 ? "accounts" : "account"}
          </div>
          <AddRoleButton onCreated={fetchWaiters} roles={creatableRoles} />
        </div>
      </div>

      {/* Table */}
      {waiters.length > 0 ? (
        <div className="rounded-xl border shadow-sm w-full overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="text-left font-semibold text-muted-foreground px-6 py-4 w-[45%]">
                  Username
                </th>
                <th className="text-left font-semibold text-muted-foreground px-6 py-4 w-[25%]">
                  Role
                </th>
                <th className="text-left font-semibold text-muted-foreground px-6 py-4 w-[20%]">
                  Added
                </th>
                <th className="text-right font-semibold text-muted-foreground px-6 py-4 w-[15%]">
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
                      <span className="font-medium">{waiter.username}</span>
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
                  <td className="px-6 py-4 text-muted-foreground">
                    {formatDate(waiter.created_at)}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-foreground hover:bg-muted"
                        onClick={() => setEditingWaiter(waiter)}
                        disabled={isPending}
                      >
                        <Pencil className="h-4 w-4" />
                        <span className="sr-only">Edit</span>
                      </Button>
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
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="text-center py-20 rounded-xl border border-dashed w-full">
          <Users className="h-10 w-10 mx-auto mb-3 text-muted-foreground/40" />
          <h3 className="font-semibold mb-1">No staff accounts yet</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Add a waiter or kitchen account to get started.
          </p>
          <AddRoleButton onCreated={fetchWaiters} roles={creatableRoles} />
        </div>
      )}

      {/* Edit employee modal */}
      <EditEmployeeModal
        waiter={editingWaiter}
        open={!!editingWaiter}
        onClose={() => setEditingWaiter(null)}
        onUpdated={({ id, username }) =>
          setWaiters((prev) =>
            prev.map((w) =>
              w.id === id ? { ...w, ...(username ? { username } : {}) } : w,
            ),
          )
        }
      />

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={!!(confirmId && confirmingWaiter)}
        title="Remove staff account?"
        description={
          confirmingWaiter
            ? `${confirmingWaiter.username} will immediately lose access to the app.`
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
