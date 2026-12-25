// lib/menu/availability.ts
// Which dishes are sold out right now. The customer menu page is cached for 15 minutes, so a
// small uncached endpoint (app/api/t/[token]/availability) tells open menus what changed. This
// module is the shared piece: a very short per-restaurant cache that every menu change drops.
import { revalidateTag, unstable_cache } from "next/cache";
import { pool } from "@/lib/db";
import { isEnforced } from "@/lib/plans/enforced";
import { readGuestAccess } from "@/lib/plans/subscription";
import { supabaseAdmin } from "@/lib/supabase/server";

// Short on purpose: the owner's toggle also drops it at once, so this only bounds how often many
// open menus can reach the database (about once per restaurant every few seconds).
const SOLD_OUT_CACHE_SECONDS = 5;

export const availabilityTag = (businessId: string) =>
  `availability-${businessId}`;

/** Drop the cached sold-out list so the next poll sees the owner's change straight away. */
export function invalidateAvailability(businessId: string) {
  revalidateTag(availabilityTag(businessId), { expire: 0 });
}

export type OrderingState = {
  enabled: boolean;
  paused: boolean;
  /** Guests may call a waiter (038). */
  waiterCall: boolean;
  /** Only there when the restaurant's subscription has ended: guests see "not available" and nothing else. */
  unavailable?: true;
};

/**
 * Whether guests can order from their phones right now, and whether the owner paused it. The cached menu page
 * says whether it is on, but only as of its last build, so an open menu asks this too and a switch the owner
 * flips shows within seconds. Cached for a few seconds like the sold-out list, and dropped by the same call
 * (`invalidateAvailability`) when the owner changes either switch. It is only a mirror: every send checks the
 * switches again on the server.
 *
 * What the restaurant's plan does not include is off here whatever the switches say (docs/plans/subscription-plans.md, 9.5).
 * The switches themselves are left as they are, for when the plan includes it again.
 */
export async function getOrderingState(businessId: string): Promise<OrderingState> {
  const lookup = unstable_cache(
    async (): Promise<OrderingState> => {
      const { rows } = await pool.query<{ enabled: boolean; paused: boolean; waiter_call: boolean }>(
        `SELECT customer_ordering_enabled AS enabled, ordering_paused AS paused, waiter_call_enabled AS waiter_call
           FROM public.business_settings WHERE business_id = $1`,
        [businessId],
      );
      const plan = await readGuestAccess(businessId);
      // No settings row means every default: off.
      return {
        enabled: plan.ordering && rows[0]?.enabled === true,
        paused: rows[0]?.paused === true,
        waiterCall: plan.waiterCall && rows[0]?.waiter_call === true,
        ...(plan.menu ? {} : { unavailable: true as const }),
      };
    },
    ["ordering-state", businessId],
    { tags: [availabilityTag(businessId)], revalidate: SOLD_OUT_CACHE_SECONDS },
  );
  return lookup();
}

// As long as the menu page itself, which shows the answer.
const MENU_OPEN_CACHE_SECONDS = 900;

/**
 * Whether guests may see this restaurant's menu at all: not once its subscription has ended. For the cached menu pages, so it
 * is cached as long as they are and dropped with them (the menu's own tag). A menu that is already open asks getOrderingState.
 */
export async function isMenuOpenToGuests(businessId: string): Promise<boolean> {
  if (!isEnforced()) return true;
  const lookup = unstable_cache(async () => (await readGuestAccess(businessId)).menu, ["menu-open-to-guests", businessId], {
    tags: [`menu-${businessId}`],
    revalidate: MENU_OPEN_CACHE_SECONDS,
  });
  return lookup();
}

// How long "this restaurant exists" is remembered. A restaurant is not deleted in normal use, so this can be long; an
// answer for one that was is only an empty sold-out list.
const KNOWN_RESTAURANT_CACHE_SECONDS = 3600;
const UNKNOWN_RESTAURANT = "unknown restaurant";

/**
 * Whether a restaurant with this id exists, for the public endpoints that take a restaurant id rather than a table
 * token (app/api/r/[businessId]/availability). Only a yes is remembered: a no is thrown out of the cached function,
 * so an id that does not exist costs one small lookup and leaves nothing in the cache (and the sold-out list is never
 * read or cached for it).
 */
export async function isKnownRestaurant(businessId: string): Promise<boolean> {
  const lookup = unstable_cache(
    async () => {
      const { rows } = await pool.query(`SELECT 1 FROM public.business_information WHERE id = $1`, [businessId]);
      if (rows.length === 0) throw new Error(UNKNOWN_RESTAURANT);
      return true;
    },
    ["known-restaurant", businessId],
    { revalidate: KNOWN_RESTAURANT_CACHE_SECONDS },
  );
  try {
    return await lookup();
  } catch (error) {
    if (error instanceof Error && error.message === UNKNOWN_RESTAURANT) return false;
    throw error;
  }
}

/** Ids of the restaurant's menu items guests cannot order: sold out, or hidden. A cached menu page that still lists a
 *  dish the owner has since hidden shows it as sold out until it refreshes. */
export async function getSoldOutItemIds(businessId: string): Promise<string[]> {
  const lookup = unstable_cache(
    async () => {
      const { data, error } = await supabaseAdmin
        .from("menu_items")
        .select("id, menu_categories!inner(business_id)")
        .eq("menu_categories.business_id", businessId)
        .or("is_available.eq.false,is_hidden.eq.true");

      // Throw so a database error is never stored as "nothing is sold out".
      if (error) throw error;
      return (data ?? []).map((row: { id: string }) => row.id);
    },
    ["sold-out-items", businessId],
    {
      tags: [availabilityTag(businessId)],
      revalidate: SOLD_OUT_CACHE_SECONDS,
    },
  );

  return lookup();
}

/**
 * Menu items that cannot be ordered. This is the authoritative, uncached check used when an order
 * is placed: every id must belong to this business, and none may be sold out.
 */
export async function checkItemsOrderable(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  businessId: string,
  itemIds: string[],
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return { ok: true };

  const { data, error } = await supabase
    .from("menu_items")
    .select("id, name, is_available, is_hidden, menu_categories!inner(business_id)")
    .in("id", ids)
    .eq("menu_categories.business_id", businessId);

  if (error) return { ok: false, error: "Failed to validate order items" };

  const rows = (data ?? []) as Array<{
    id: string;
    name: string | null;
    is_available: boolean | null;
    is_hidden: boolean | null;
  }>;

  // Every item must be on this business's own menu
  if (rows.length !== ids.length) {
    return { ok: false, error: "One or more items are not on your menu" };
  }

  // A hidden dish cannot be ordered either (a guest on an old page may still have it): it is told the same.
  const soldOut = rows
    .filter((row) => row.is_available === false || row.is_hidden === true)
    .map((row) => row.name || "An item");
  if (soldOut.length > 0) return { ok: false, error: soldOutMessage(soldOut) };

  return { ok: true };
}

export function soldOutMessage(names: string[]): string {
  const list = names.join(", ");
  return names.length === 1
    ? `${list} is sold out. Please remove it and try again.`
    : `${list} are sold out. Please remove them and try again.`;
}
