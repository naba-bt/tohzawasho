"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Users, Trash2, Pencil } from "lucide-react";
import { StaffRole, Waiter } from "@/lib/types/employee";
import { getWaiters, deleteWaiter } from "@/lib/actions/employee/actions";
import EditEmployeeModal from "@/components/employee/EditEmployeeModal";
import type { Confirmation } from "@/components/employee/ConfirmIdentity";
import { EmployeeError } from "@/components/ui/dashboard-error";
import { AddRoleButton } from "@/components/owner-nav/AddRoleButton";
import { PageHeader } from "@/components/owner-nav/page-header";
import { PageShell } from "@/components/owner-nav/page-shell";
import { EmployeeSkeleton } from "@/components/employee/employee-skeleton";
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

// "24 Nov 2026"
function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const STATUS_LABELS: Record<Waiter["status"], string> = {
  approved: "Active",
  pending: "Pending approval",
  rejected: "Rejected",
};

export default function EmployeeClient({
  initialWaiters,
  creatableRoles,
  confirmation,
}: {
  /** Loaded on the server; null makes the page fetch them itself. */
  initialWaiters: Waiter[] | null;
  /** The roles the owner can give right now (the server decides; `bar` is off until it is safe). */
  creatableRoles: StaffRole[];
  confirmation: Confirmation;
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

  // Back from "confirm with Google": say how it went, then take the marker out of the address.
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("confirmed");
    if (!result) return;
    if (result === "ok") toast.success("Confirmed with Google. Open the staff member again to save your change.");
    else toast.error(result === "wrong_account" ? "That was a different Google account than the one linked to yours." : "Could not confirm with Google. Please try again.");
    url.searchParams.delete("confirmed");
    window.history.replaceState(null, "", url.pathname + url.search);
  }, []);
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

  if (isLoading) return <EmployeeSkeleton />;
  if (error) return <EmployeeError message={error} onRetry={fetchWaiters} />;

  const confirmingWaiter = waiters.find((w) => w.id === confirmId);

  return (
    <PageShell>
      <PageHeader
        title="Staff"
        description="Waiter, kitchen and bar accounts for your restaurant. Each person logs in with their own username."
        actions={
          <>
            <span className="text-sm text-muted-foreground">
              {waiters.length} {waiters.length !== 1 ? "accounts" : "account"}
            </span>
            {waiters.length > 0 && (
              <AddRoleButton onCreated={fetchWaiters} roles={creatableRoles} />
            )}
          </>
        }
      />

      {waiters.length > 0 ? (
        <>
          {/* Phone: one card per person */}
          <ul className="space-y-3 sm:hidden">
            {waiters.map((waiter) => (
              <li
                key={waiter.id}
                className="rounded-xl border bg-background p-4 shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10">
                    <span
                      aria-hidden
                      className="text-xs font-bold uppercase text-primary-ink"
                    >
                      {waiter.username.slice(0, 2)}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{waiter.username}</p>
                    <p className="text-xs text-muted-foreground">
                      {STATUS_LABELS[waiter.status] ?? waiter.status} · Added{" "}
                      {formatDate(waiter.created_at)}
                    </p>
                  </div>
                  <Badge
                    variant="outline"
                    className={`shrink-0 px-2.5 py-0.5 text-xs ${ROLE_BADGE_CLASS[waiter.role] ?? ""}`}
                  >
                    {ROLE_LABELS[waiter.role] ?? waiter.role}
                  </Badge>
                </div>
                <div className="mt-3 flex gap-2">
                  <Button
                    variant="outline"
                    className="h-11 flex-1"
                    onClick={() => setEditingWaiter(waiter)}
                    disabled={isPending}
                    aria-label={`Edit ${waiter.username}`}
                  >
                    <Pencil className="h-4 w-4" />
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    className="h-11 flex-1 text-red-700 hover:bg-red-50 hover:text-red-700"
                    onClick={() => setConfirmId(waiter.id)}
                    disabled={isPending}
                    aria-label={`Remove ${waiter.username}`}
                  >
                    <Trash2 className="h-4 w-4" />
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>

          {/* sm and up: table. `relative` keeps the sr-only text clipped inside the scroll area. */}
          <div className="relative hidden w-full overflow-x-auto rounded-xl border shadow-sm sm:block">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="w-[40%] px-6 py-4 text-left font-semibold text-muted-foreground">
                    Username
                  </th>
                  <th className="w-[20%] px-6 py-4 text-left font-semibold text-muted-foreground">
                    Role
                  </th>
                  <th className="w-[20%] px-6 py-4 text-left font-semibold text-muted-foreground">
                    Added
                  </th>
                  <th className="w-[20%] px-6 py-4 text-right font-semibold text-muted-foreground">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {waiters.map((waiter) => (
                  <tr
                    key={waiter.id}
                    className="bg-background transition-colors hover:bg-muted/20"
                  >
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10">
                          <span
                            aria-hidden
                            className="text-xs font-bold uppercase text-primary-ink"
                          >
                            {waiter.username.slice(0, 2)}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-medium">
                            {waiter.username}
                          </p>
                          {waiter.status !== "approved" && (
                            <p className="text-xs text-muted-foreground">
                              {STATUS_LABELS[waiter.status] ?? waiter.status}
                            </p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <Badge
                        variant="outline"
                        className={`px-2.5 py-0.5 text-xs ${ROLE_BADGE_CLASS[waiter.role] ?? ""}`}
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
                          className="text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() => setEditingWaiter(waiter)}
                          disabled={isPending}
                          aria-label={`Edit ${waiter.username}`}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-muted-foreground hover:bg-red-50 hover:text-red-700"
                          onClick={() => setConfirmId(waiter.id)}
                          disabled={isPending}
                          aria-label={`Remove ${waiter.username}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="w-full rounded-xl border border-dashed px-4 py-16 text-center">
          <Users className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
          <h2 className="mb-1 font-semibold">No staff yet</h2>
          <p className="mx-auto mb-5 max-w-sm text-sm text-muted-foreground">
            Add a waiter, kitchen or bar account so your team can take and
            prepare orders from their own phone.
          </p>
          <AddRoleButton onCreated={fetchWaiters} roles={creatableRoles} />
        </div>
      )}

      {/* Edit employee modal */}
      <EditEmployeeModal
        confirmation={confirmation}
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
        title="Remove this staff account?"
        description={
          confirmingWaiter
            ? `${confirmingWaiter.username} will immediately lose access to the app.`
            : undefined
        }
        confirmLabel="Remove account"
        destructive
        isPending={isPending}
        onConfirm={() => confirmId && handleDelete(confirmId)}
        onCancel={() => setConfirmId(null)}
      />
    </PageShell>
  );
}
