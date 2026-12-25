// app/owner-dashboard/page.tsx
// /owner-dashboard has no page of its own; it sends the owner where they most likely need to be:
// Orders while the restaurant is open, the Dashboard when it is closed (and the person may see it: a restaurant admin
// without that permission goes to Orders, not to the Dashboard and back).
import { redirect } from "next/navigation";
import { planHome } from "@/lib/auth/page-guard";
import { requirePermission } from "@/lib/auth/roles";
import { NO_ACCESS_NOTICE, withNoAccessNotice } from "@/lib/auth/routing";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// "now" in Bhutan (UTC+6, no daylight saving), whatever time zone the server runs in.
function bhutanNow(): { day: string; yesterday: string; minutes: number } {
  const t = new Date(Date.now() + 6 * 60 * 60 * 1000);
  const dow = t.getUTCDay();
  return { day: DAYS[dow], yesterday: DAYS[(dow + 6) % 7], minutes: t.getUTCHours() * 60 + t.getUTCMinutes() };
}

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + (m || 0);
}

async function isOpenNow(): Promise<boolean> {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return false;
    const { data: business } = await supabase
      .from("business_information")
      .select("id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (!business) return false;
    const { day, yesterday, minutes } = bhutanNow();
    const { data: rows } = await supabase
      .from("business_hours")
      .select("day_of_week, opening_time, closing_time, is_closed")
      .eq("business_id", business.id)
      .in("day_of_week", [day, yesterday]);
    const today = rows?.find((r) => r.day_of_week === day);
    const before = rows?.find((r) => r.day_of_week === yesterday);
    // A closing time before the opening time means that day's hours run past midnight.
    if (today && !today.is_closed) {
      const open = toMinutes(today.opening_time);
      const close = toMinutes(today.closing_time);
      if (close > open ? minutes >= open && minutes < close : minutes >= open) return true;
    }
    // Yesterday's late hours can still be running in the small hours of today.
    if (before && !before.is_closed) {
      const open = toMinutes(before.opening_time);
      const close = toMinutes(before.closing_time);
      if (close <= open && minutes < close) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export default async function OwnerHome({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // A person the proxy sent here from a page they may not use keeps the notice on the way to the page that opens.
  const { notice } = await searchParams;
  const go = (target: string): never => redirect(notice === NO_ACCESS_NOTICE ? withNoAccessNotice(target) : target);

  // Orders and the Dashboard are both in Premium: on another plan there is one page that is home, open or closed.
  const elsewhere = await planHome();
  if (elsewhere) go(elsewhere);

  if (await isOpenNow()) go("/owner-dashboard/order");
  // Not signed in (or the check failed): the Dashboard's own guard sends them to the login page, as before.
  const access = await requirePermission("analytics:view").catch(() => null);
  const refused = access !== null && !access.ok && access.error !== "User not authenticated";
  return go(refused ? "/owner-dashboard/order" : "/owner-dashboard/dashboard");
}
