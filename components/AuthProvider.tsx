"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

import { can, type Permission, type Role } from "@/lib/auth/permissions";

// Define types
interface UserProfile {
  id: string;
  business_name: string;
  role: Role;
  status: "pending" | "approved" | "rejected";
  first_login: boolean;
  employer_business_id?: string;
  /** What this person may do now, the defaults plus any granted permissions. For showing and hiding only: the server decides. */
  permissions?: Permission[];
}

interface AuthContextType {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  user: any | null;
  /** The signed-in user's profile (role, status, employer). See useAuthProfile. */
  profile: UserProfile | null;
  /** True while the session check is running. */
  loading: boolean;
  /** True while someone is signed in and their profile has not loaded yet. */
  profileLoading: boolean;
  error: string | null;
  requestProfile: () => void;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

// Create context
const AuthContext = createContext<AuthContextType>({
  user: null,
  profile: null,
  loading: true,
  profileLoading: false,
  error: null,
  requestProfile: () => {},
  signOut: async () => {},
  refreshSession: async () => {},
});

// Auth provider component
export function AuthProvider({ children }: { children: React.ReactNode }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [user, setUser] = useState<any | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Sessions live on the server (cookie). /api/auth/me returns the user and their profile in a
  // single request, so there is no separate lazy profile fetch.
  const loadSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to get session");
      const data = await res.json();
      setUser(data.user);
      setProfile(data.profile);
      setError(null);
    } catch (err) {
      console.error("Auth check error:", err);
      setError("Failed to get session");
    }
  }, []);

  useEffect(() => {
    loadSession().finally(() => setLoading(false));
  }, [loadSession]);

  // Clean server-side logout with hard refresh
  const signOut = async () => {
    try {
      // Call server-side logout API
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
      });

      const result = await response.json();

      if (!result.success) {
        throw new Error("Server logout failed");
      }

      // Clear local state
      setUser(null);
      setProfile(null);
      setError(null);

      // Clear localStorage/sessionStorage as backup
      localStorage.clear();
      sessionStorage.clear();

      // Do a hard refresh to /login to clear all caches and prevent back button access
      window.location.href = "/login";
    } catch (err) {
      console.error("Sign out error:", err);

      // Even if server logout fails, clear local state and do hard redirect
      setUser(null);
      setProfile(null);

      // Clear localStorage/sessionStorage as backup
      localStorage.clear();
      sessionStorage.clear();

      // Do a hard refresh to /login
      window.location.href = "/login";

      throw err; // Re-throw so UI can handle error
    }
  };

  // Re-read the session. Used after login and after first-login setup, because this provider
  // is mounted in the root layout and keeps the state it loaded before those happened.
  const refreshSession = loadSession;

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        profileLoading: false,
        error,
        requestProfile: () => {},
        signOut,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

const useAuthContext = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};

// Session only (user, signOut...).
export const useAuth = () => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { profile, profileLoading, requestProfile, ...session } =
    useAuthContext();
  return session;
};

// Session plus the profile. Kept so screens written against the lazy-profile API keep working;
// the profile arrives with the session, so `loading` is the only wait.
export const useAuthProfile = () => {
  const { requestProfile, profileLoading, loading, ...rest } = useAuthContext();
  useEffect(() => {
    requestProfile();
  }, [requestProfile]);
  return { ...rest, loading: loading || profileLoading };
};

/**
 * May the signed-in person do this? The defaults plus whatever was granted to their role, as the server listed them in
 * /api/auth/me. For showing and hiding only; every action checks again on the server. False until the profile has loaded.
 */
export const useCan = (permission: Permission): boolean => {
  const { profile } = useAuthContext();
  if (!profile) return false;
  return profile.permissions ? profile.permissions.includes(permission) : can(profile.role, permission);
};
