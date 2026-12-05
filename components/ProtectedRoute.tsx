"use client";

import { Loader2 } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuthProfile } from "./AuthProvider";
import { homeFor, withNoAccessNotice } from "@/lib/auth/routing";

interface ProtectedRouteProps {
  children: React.ReactNode;
  /** The roles that may see this area; anyone else is sent to their own. */
  allowedRoles?: readonly string[];
}

export default function ProtectedRoute({
  children,
  allowedRoles,
}: ProtectedRouteProps) {
  const { user, profile, loading, error } = useAuthProfile();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!loading) {
      // Not authenticated
      if (!user) {
        router.push("/login");
        return;
      }

      // No profile
      if (!profile) {
        router.push("/login");
        return;
      }

      // Not approved
      if (profile.status !== "approved") {
        router.push("/login");
        return;
      }

      // First login - redirect to setup
      if (profile.first_login && pathname !== "/information-setup") {
        router.push("/information-setup");
        return;
      }

      // Check role requirements
      if (allowedRoles && !allowedRoles.includes(profile.role)) {
        // Staff go to the order page, as the server does.
        const home = homeFor(profile.role);
        router.push(home ? withNoAccessNotice(home) : "/login");
        return;
      }
    }
  }, [loading, user, profile, router, allowedRoles, pathname]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="h-12 w-12 animate-spin text-primary-ink mx-auto" />
          <p className="mt-4 text-gray-600">Loading...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <p className="text-red-600">{error}</p>
          <button
            onClick={() => router.push("/login")}
            className="mt-4 px-4 py-2 bg-primary-strong text-white rounded hover:bg-copper-800"
          >
            Back to Login
          </button>
        </div>
      </div>
    );
  }

  // Authentication, role and status are valid, render children
  return <>{children}</>;
}
