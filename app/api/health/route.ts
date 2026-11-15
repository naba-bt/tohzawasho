// Health check for the container (see the Dockerfile HEALTHCHECK) and the deploy rollback:
// answers 200 only when the app can run a query, so a wrong DATABASE_URL or password fails it.
import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await query("SELECT 1");
    return Response.json({ ok: true });
  } catch (error) {
    console.error("health check: database unreachable", error instanceof Error ? error.message : error);
    return Response.json({ ok: false }, { status: 503 });
  }
}
