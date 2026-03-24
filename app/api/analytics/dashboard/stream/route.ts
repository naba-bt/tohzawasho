import { notifyAnalyticsUpdate, subscribe } from "@/lib/realtime/eventBus";
import { createSupabaseServerClient, supabaseAdmin } from "@/lib/supabase/server";
// import { NextRequest } from "next/server";

async function resolveBusinessId(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  // Try owner first
  const { data: businessInfo } = await supabaseAdmin
    .from("business_information")
    .select("id")
    .eq("user_id", user.id)
    .single();
  if (businessInfo?.id) return businessInfo.id;

  // Fallback: waiter profile
  const { data: profile } = await supabaseAdmin
    .from("user_profiles")
    .select("employer_business_id")
    .eq("id", user.id)
    .single();

  return profile?.employer_business_id || null;
}

export async function GET() {
  const businessId = await resolveBusinessId();
  if (!businessId) {
    return new Response("Unauthorized", { status: 401 });
  }

  const stream = new ReadableStream({
    start(controller) {
      const unsubscribe = subscribe(businessId, controller);

      return () => {
        unsubscribe();
      };
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      Connection: "keep-alive",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}

// Optional: endpoint to manually trigger (useful for future webhooks/testing)
export async function POST() {
  const businessId = await resolveBusinessId();
  if (!businessId) {
    return new Response("Unauthorized", { status: 401 });
  }
  notifyAnalyticsUpdate(businessId);
  return new Response("ok", { status: 200 });
}
