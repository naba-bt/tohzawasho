import { supabaseAdmin } from "@/lib/supabase/server";
import { requirePermissionForRoute } from "@/lib/auth/roles";
import { NextRequest, NextResponse } from "next/server";

// Get all restaurants for super admin
export async function GET() {
  try {
    const access = await requirePermissionForRoute("restaurant:list");
    if (!access.ok) return access.response;

    // Fetch every restaurant owner. One that is approved but has not finished business setup yet is still listed,
    // marked `setupComplete: false`, so the platform can see them. A pending owner is on the Pending Registrations
    // page (and a rejected one is deleted), so one without a business is listed here only once approved.
    const { data: profiles, error: restaurantsError } = await supabaseAdmin
      .from("user_profiles")
      .select("id, business_name, phone_number, status, created_at")
      .eq("role", "restaurant-owner")
      .order("created_at", { ascending: false });

    if (restaurantsError) {
      throw new Error("Failed to fetch restaurants data");
    }

    const { data: businessRows, error: businessError } = await supabaseAdmin
      .from("business_information")
      .select("id, user_id, business_type, location, logo_url, cover_photo_url, description")
      .in("user_id", (profiles ?? []).map((p) => p.id));

    if (businessError) {
      throw new Error("Failed to fetch restaurants data");
    }

    // Which restaurants have customer ordering switched on (no settings row means off).
    const { data: settingsRows, error: settingsError } = await supabaseAdmin
      .from("business_settings")
      .select("business_id, customer_ordering_enabled")
      .in("business_id", (businessRows ?? []).map((b) => b.id));

    if (settingsError) {
      throw new Error("Failed to fetch restaurants data");
    }

    const orderingByBusiness = new Map(
      (settingsRows ?? []).map((s) => [s.business_id, s.customer_ordering_enabled === true]),
    );

    const businessByUser = new Map((businessRows ?? []).map((b) => [b.user_id, b]));
    const restaurants = (profiles ?? [])
      .filter((p) => businessByUser.has(p.id) || p.status === "approved")
      .map((p) => ({ ...p, business_information: [businessByUser.get(p.id)] }));

    // Get user emails from auth.users table
    const { data: authUsers, error: authError } =
      await supabaseAdmin.auth.admin.listUsers();

    if (authError) {
      throw new Error("Failed to fetch user auth data");
    }

    // Create a map of user emails
    const emailMap = new Map();
    authUsers.users.forEach((authUser) => {
      emailMap.set(authUser.id, authUser.email);
    });

    // Transform the data to match the frontend interface
    const transformedRestaurants =
      restaurants?.map((restaurant) => {
        const businessInfo = restaurant.business_information[0]; // Should be only one; none before setup

        return {
          id: restaurant.id,
          // The business, which is what the platform's per-restaurant features are keyed by.
          businessId: businessInfo?.id ?? null,
          // false: approved, but the owner has not signed in and set up the restaurant yet.
          setupComplete: !!businessInfo,
          customerOrdering: businessInfo?.id
            ? orderingByBusiness.get(businessInfo.id) === true
            : false,
          businessName: restaurant.business_name,
          ownerName: restaurant.business_name, // Using business name as owner name for now
          email: emailMap.get(restaurant.id) || "",
          phone: restaurant.phone_number,
          businessType: businessInfo?.business_type || "Unknown",
          location: businessInfo?.location || "Unknown",
          registeredDate: new Date(restaurant.created_at)
            .toISOString()
            .split("T")[0],
          status: mapUserStatusToRestaurantStatus(restaurant.status),
          logo: businessInfo?.logo_url || null,
          description: businessInfo?.description || null,
          coverPhoto: businessInfo?.cover_photo_url || null,
        };
      }) || [];

    // Calculate stats
    const stats = {
      total: transformedRestaurants.length,
      active: transformedRestaurants.filter((r) => r.status === "active")
        .length,
      inactive: transformedRestaurants.filter((r) => r.status === "inactive")
        .length,
      suspended: transformedRestaurants.filter((r) => r.status === "suspended")
        .length,
      setupPending: transformedRestaurants.filter((r) => !r.setupComplete).length,
    };

    return NextResponse.json({
      success: true,
      data: {
        restaurants: transformedRestaurants,
        stats,
      },
    });
  } catch (error) {
    console.error("Restaurants fetch error:", error);
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to fetch restaurants data",
      },
      { status: 500 }
    );
  }
}

// Update restaurant status
export async function PATCH(request: NextRequest) {
  try {
    const access = await requirePermissionForRoute("restaurant:suspend");
    if (!access.ok) return access.response;

    const { restaurantId, newStatus } = await request.json();

    if (!restaurantId || !newStatus) {
      return NextResponse.json(
        { success: false, error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Map restaurant status back to user profile status
    const userStatus = mapRestaurantStatusToUserStatus(newStatus);

    // Update the restaurant status in user_profiles
    const { error: updateError } = await supabaseAdmin
      .from("user_profiles")
      .update({ status: userStatus })
      .eq("id", restaurantId)
      .eq("role", "restaurant-owner");

    if (updateError) {
      throw new Error("Failed to update restaurant status");
    }

    // Suspending a restaurant signs its owner out straight away.
    if (userStatus !== "approved") {
      const { error: sessionError } = await supabaseAdmin
        .from("sessions")
        .delete()
        .eq("user_id", restaurantId);
      if (sessionError) throw new Error("Failed to end the owner's sessions");
    }

    return NextResponse.json({
      success: true,
      message: "Restaurant status updated successfully",
    });
  } catch (error) {
    console.error("Restaurant status update error:", error);
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to update restaurant status",
      },
      { status: 500 }
    );
  }
}

// Helper function to map user profile status to restaurant status
function mapUserStatusToRestaurantStatus(
  userStatus: string
): "active" | "inactive" | "suspended" {
  switch (userStatus) {
    case "approved":
      return "active";
    case "pending":
      return "inactive";
    case "rejected":
      return "suspended";
    default:
      return "inactive";
  }
}

// Helper function to map restaurant status back to user profile status
function mapRestaurantStatusToUserStatus(
  restaurantStatus: string
): "approved" | "pending" | "rejected" {
  switch (restaurantStatus) {
    case "active":
      return "approved";
    case "inactive":
      return "pending";
    case "suspended":
      return "rejected";
    default:
      return "pending";
  }
}
