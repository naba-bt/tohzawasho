// lib/audit/people.ts
// The names the Activity filters offer: restaurants for the platform pages, a restaurant's own accounts for its owner. Names only,
// never a platform account (a restaurant must not learn which platform admin acted: docs/plans/audit-logging.md, 9.3).
import { query } from "@/lib/db";

export interface Option {
  id: string;
  name: string;
}

/** Every restaurant, by name, for the Where filter of the platform page. */
export async function listRestaurantOptions(): Promise<Option[]> {
  return query<Option>(
    `SELECT b.id, p.business_name AS name
       FROM business_information b JOIN user_profiles p ON p.id = b.user_id
      ORDER BY lower(p.business_name)`,
  );
}

/** The owner and the staff and admin accounts of ONE restaurant (the caller's own: it comes from the session). */
export async function listAccountOptions(businessId: string): Promise<Option[]> {
  if (!businessId) return [];
  return query<Option>(
    `SELECT p.id, COALESCE(NULLIF(p.username, ''), u.email, 'Account') AS name
       FROM user_profiles p JOIN users u ON u.id = p.id
      WHERE p.employer_business_id = $1 AND p.role IN ('restaurant-admin', 'waiter', 'kitchen', 'bar')
     UNION
     SELECT p.id, COALESCE(NULLIF(p.username, ''), p.business_name, 'Owner') AS name
       FROM business_information b JOIN user_profiles p ON p.id = b.user_id
      WHERE b.id = $1
      ORDER BY name`,
    [businessId],
  );
}
