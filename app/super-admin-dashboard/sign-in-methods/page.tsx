// app/super-admin-dashboard/sign-in-methods/page.tsx
import { redirect } from "next/navigation";
import { getSignInRollout } from "@/lib/actions/rollout/actions";
import { homeAfterRefusal } from "@/lib/auth/refusal";
import { PLATFORM_HOME } from "@/lib/auth/routing";

const ROLE_NAMES = {
  "super-admin": "Platform owner",
  "platform-admin": "Platform admins",
  "restaurant-owner": "Restaurant owners",
  "restaurant-admin": "Restaurant admins",
} as const;

// Who has linked Google and who has not, per role, and which roles still take a password. The switch itself is a server
// setting (PASSWORD_LOGIN_ROLES), changed by whoever runs the server once every account in a role has linked.
export default async function SignInMethodsPage() {
  const result = await getSignInRollout().catch(() => null);
  if (!result?.success) redirect(homeAfterRefusal(PLATFORM_HOME, result?.error));
  const { rollout } = result;
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-4 pb-10 sm:px-6">
      <div>
        <h1 className="text-2xl font-semibold">Sign-in methods</h1>
        <p className="text-sm text-muted-foreground">
          Who has linked a Google account. A role&apos;s password can be switched off once everyone in it has linked.
        </p>
      </div>
      {!rollout.googleConfigured && <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Google sign-in is not turned on for this server yet.</p>}
      {rollout.roles.map((role) => (
        <section key={role.role} aria-labelledby={`role-${role.role}`} className="space-y-2 rounded-xl border bg-background p-4 shadow-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id={`role-${role.role}`} className="text-lg font-semibold">
              {ROLE_NAMES[role.role]}
            </h2>
            <p className="text-sm text-muted-foreground">
              {role.linked} of {role.total} linked · Google {role.googleOpen ? "open" : "not open"} · password {role.passwordOn ? "on" : "off"}
            </p>
          </div>
          {role.lockedOut > 0 && (
            <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {role.lockedOut} account{role.lockedOut === 1 ? "" : "s"} cannot sign in: the password is off for this role and Google is not linked. They need account recovery.
            </p>
          )}
          {role.unlinked.length > 0 ? (
            <ul className="divide-y rounded-lg border text-sm">
              {role.unlinked.map((account) => (
                <li key={account.email} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                  <span>{account.email}</span>
                  <span className="text-muted-foreground">{account.name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{role.total === 0 ? "No accounts yet." : "Everyone has linked Google."}</p>
          )}
        </section>
      ))}
    </div>
  );
}
