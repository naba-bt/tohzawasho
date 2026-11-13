// lib/supabase/server.ts
// Supabase is being replaced by plain Postgres. These exports keep their old names so call
// sites stay unchanged, but both clients now run on lib/db/pgrest. There is no row-level
// security any more: every query must scope itself (business_id, user id) explicitly.
import { createDbClient } from "@/lib/db/pgrest";

export async function createSupabaseServerClient() {
  return createDbClient();
}

// For admin operations (server-side only)
export const supabaseAdmin = createDbClient();
