// app/owner-dashboard/page.tsx
// /owner-dashboard has no page of its own; it sends the owner where they most likely need to be:
// Orders while the restaurant is open, the Dashboard when it is closed.
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// "now" in Bhutan (UTC+6, no daylight saving), whatever time zone the server runs in.
function bhutanNow(): { day: string; minutes: number } {
  const t = new Date(Date.now() + 6 * 60 * 60 * 1000);
  return { day: DAYS[t.getUTCDay()], minutes: t.getUTCHours() * 60 + t.getUTCMinutes() };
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
    const { day, minutes } = bhutanNow();
    const { data: hours } = await supabase
      .from("business_hours")
      .select("opening_time, closing_time, is_closed")
      .eq("business_id", business.id)
      .eq("day_of_week", day)
      .maybeSingle();
    if (!hours || hours.is_closed) return false;
    const open = toMinutes(hours.opening_time);
    const close = toMinutes(hours.closing_time);
    // A closing time before the opening time means it runs past midnight.
    return close > open ? minutes >= open && minutes < close : minutes >= open || minutes < close;
  } catch {
    return false;
  }
}

export default async function OwnerHome() {
  redirect((await isOpenNow()) ? "/owner-dashboard/order" : "/owner-dashboard/dashboard");
}
