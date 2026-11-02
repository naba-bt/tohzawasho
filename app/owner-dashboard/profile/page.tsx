// app/owner-dashboard/profile/page.tsx
import { getProfileData } from "@/lib/actions/profile/actions";
import { getSidebarData } from "@/lib/actions/user/actions";
import ProfileClient from "./profile-client";

// Loads the profile and business name once on the server (the page used to make four
// separate calls from the browser, one after another). If that fails the client falls
// back to fetching them itself.
export default async function ProfilePage() {
  const [profile, sidebar] = await Promise.all([
    getProfileData().catch(() => null),
    getSidebarData().catch(() => null),
  ]);
  return (
    <ProfileClient
      initialProfile={profile?.success && profile.data ? profile.data : null}
      initialBusinessName={
        sidebar?.success && sidebar.data ? sidebar.data.businessName : ""
      }
    />
  );
}
