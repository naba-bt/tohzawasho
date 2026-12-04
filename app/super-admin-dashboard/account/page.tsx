// app/super-admin-dashboard/account/page.tsx
import { GoogleSignInCard } from "@/components/account/GoogleSignInCard";

export default function SuperAdminAccountPage() {
  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 px-4 pb-10 sm:px-6">
      <div>
        <h1 className="text-2xl font-semibold">Account</h1>
        <p className="text-sm text-muted-foreground">How you sign in to the platform.</p>
      </div>
      <GoogleSignInCard />
    </div>
  );
}
