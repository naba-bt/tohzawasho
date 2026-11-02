"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createSupabaseClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";

// Define types
interface UserProfile {
  id: string;
  business_name: string;
  role: "super-admin" | "restaurant-owner" | "waiter" | "kitchen";
  status: "pending" | "approved" | "rejected";
  first_login: boolean;
  employer_business_id?: string;
}

interface AuthContextType {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  user: any | null;
  /** The signed-in user's row in user_profiles. Loaded on demand: see useAuthProfile. */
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
  // The profile is only needed by a few screens (the order page, ProtectedRoute), so
  // it is fetched once one of them asks for it rather than on every page load.
  const [profileRequested, setProfileRequested] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const profileFetchedFor = useRef<string | null>(null);
  const requestProfile = useCallback(() => setProfileRequested(true), []);

  const router = useRouter();
  const supabase = createSupabaseClient();

  // Initial session check
  useEffect(() => {
    const checkSession = async () => {
      try {
        setLoading(true);

        // Get current session
        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();

        if (sessionError) {
          console.error("Session error:", sessionError);
          setError("Failed to get session");
          return;
        }

        if (!session?.user) {
          setUser(null);
          setProfile(null);
          setError(null);
          return;
        }

        setUser(session.user);
        setError(null);
      } catch (err) {
        console.error("Auth check error:", err);
        setError("An unexpected error occurred");
      } finally {
        setLoading(false);
      }
    };

    checkSession();

    // Listen for auth state changes.
    // Keep this callback synchronous: auth-js awaits it while signing in (and,
    // before 2.118, while holding its init lock), so awaiting another Supabase
    // call here can deadlock and leave signInWithPassword hanging. The profile
    // fetch is deferred until the callback has returned.
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN" && session) {
        setUser(session.user);
        // A different user signing in needs their own profile; the effect below
        // fetches it again if a screen has asked for it.
        if (profileFetchedFor.current !== session.user.id) {
          profileFetchedFor.current = null;
          setProfile(null);
          setProfileLoaded(false);
        }
      } else if (event === "SIGNED_OUT") {
        setUser(null);
        setProfile(null);
        setProfileLoaded(false);
        profileFetchedFor.current = null;
        router.push("/login");
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [router, supabase]);

  // Fetch the profile once a screen has asked for it. Doing this in an effect
  // (not in the auth callback above) keeps the callback synchronous, which avoids
  // the auth-js lock deadlock described there.
  const userId: string | undefined = user?.id;
  useEffect(() => {
    if (!profileRequested || !userId) return;
    if (profileFetchedFor.current === userId) return;
    profileFetchedFor.current = userId;

    let cancelled = false;
    let done = false;
    (async () => {
      const { data: profileData, error: profileError } = await supabase
        .from("user_profiles")
        .select("*")
        .eq("id", userId)
        .single();
      if (cancelled) return;
      if (profileError) {
        console.error("Profile error:", profileError);
        setError("Failed to get user profile");
      } else {
        setProfile(profileData);
        setError(null);
      }
      done = true;
      setProfileLoaded(true);
    })();

    return () => {
      cancelled = true;
      // Allow a retry if the effect was torn down before the fetch finished.
      if (!done && profileFetchedFor.current === userId) {
        profileFetchedFor.current = null;
      }
    };
  }, [profileRequested, userId, supabase]);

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

  // Refresh session function
  const refreshSession = async () => {
    try {
      const { data, error } = await supabase.auth.refreshSession();
      if (error) throw error;

      if (data.session) {
        setUser(data.session.user);
      }
    } catch (err) {
      console.error("Refresh session error:", err);
      setError("Failed to refresh session");
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        profileLoading: !!userId && !profileLoaded,
        error,
        requestProfile,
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

// Session only (user, signOut...). It does not load the profile, so pages that just
// need to sign out or know whether someone is logged in cost no extra query.
export const useAuth = () => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { profile, profileLoading, requestProfile, ...session } =
    useAuthContext();
  return session;
};

// Session plus the user_profiles row. The first component to use this triggers the
// profile query; `loading` stays true until both the session and profile are known.
export const useAuthProfile = () => {
  const { requestProfile, profileLoading, loading, ...rest } = useAuthContext();
  useEffect(() => {
    requestProfile();
  }, [requestProfile]);
  return { ...rest, loading: loading || profileLoading };
};
