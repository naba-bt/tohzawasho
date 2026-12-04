"use client";

// Admins and invitations for one scope: the owner's restaurant admins, or the platform admins. The lists come from the
// server; inviting, resending and revoking POST to the route for this scope (same-origin only), and removing an admin is
// a server action. The server decides who may do what: this only shows the buttons.
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import type { AdminsView } from "@/lib/actions/invites/actions";

interface Props {
  /** Wording: "admin" for a restaurant's, "platform admin" for the platform's. */
  noun: string;
  /** The route for this scope, e.g. /api/invites/restaurant-admin. */
  endpoint: string;
  view: AdminsView;
  remove: (id: string) => Promise<{ success: boolean; error?: string }>;
}

const when = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export default function AdminInvitesPanel({ noun, endpoint, view, remove }: Props) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  const call = async (body: Record<string, string>, done: string) => {
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = (await response.json().catch(() => null)) as { success?: boolean; error?: string } | null;
      if (!response.ok || !result?.success) {
        toast.error(result?.error ?? "Something went wrong. Please try again.");
        return false;
      }
      toast.success(done);
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  };

  const invite = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await call({ action: "create", email: email.trim() }, "Invitation sent")) setEmail("");
  };

  const removeAdmin = async (id: string, address: string) => {
    if (!window.confirm(`Remove ${address}? They will be signed out and can no longer sign in.`)) return;
    setBusy(true);
    const result = await remove(id);
    setBusy(false);
    if (!result.success) return void toast.error(result.error ?? "Could not remove this account");
    toast.success("Removed");
    router.refresh();
  };

  const headingId = `${noun.replace(/\s+/g, "-")}-heading`;
  const open = view.invites.filter((i) => i.status === "open" || i.status === "expired");

  return (
    <section aria-labelledby={headingId} className="mx-auto w-full max-w-[110rem] space-y-5 px-4 pb-10 sm:px-6">
      <div>
        <h2 id={headingId} className="text-lg font-semibold capitalize">
          {noun}s
        </h2>
        <p className="text-sm text-muted-foreground">
          {noun === "admin" ? "Admins run the restaurant day to day. They cannot manage other admins or billing." : "Platform admins review signups and manage restaurants."}{" "}
          They sign in with Google, using the email address you invite.
        </p>
      </div>

      {view.canInvite ? (
        <form onSubmit={invite} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex-1 text-sm">
            <span className="mb-1 block font-medium">Email address of the new {noun}</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@gmail.com"
              autoComplete="off"
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            />
          </label>
          <Button type="submit" disabled={busy || !email.trim()}>
            Send invitation
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">Invitations are not turned on yet.</p>
      )}

      <div>
        <h3 className="mb-2 text-sm font-medium">Current {noun}s</h3>
        {view.admins.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-background shadow-sm">
            {view.admins.map((admin) => (
              <li key={admin.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span>
                  {admin.email} <span className="text-xs text-muted-foreground">· since {when(admin.created_at)}</span>
                </span>
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => removeAdmin(admin.id, admin.email)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {open.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-medium">Invitations waiting</h3>
          <ul className="divide-y rounded-xl border bg-background shadow-sm">
            {open.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span>
                  {item.email}{" "}
                  <span className="text-xs text-muted-foreground">
                    · {item.status === "expired" ? `expired ${when(item.expiresAt)}` : `valid until ${when(item.expiresAt)}`}
                  </span>
                </span>
                <span className="flex gap-2">
                  {view.canInvite && (
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => call({ action: "resend", id: item.id }, "A new link was sent")}>
                      {item.status === "expired" ? "Invite again" : "Resend"}
                    </Button>
                  )}
                  {item.status === "open" && (
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => call({ action: "revoke", id: item.id }, "Invitation cancelled")}>
                      Cancel
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
