// app/storage/v1/object/public/[...path]/route.ts
// Serves files from local storage at the same URL shape Supabase Storage used, so stored URLs
// need only their host removed. Licence documents are restricted to super-admins.
import { promises as fs } from "fs";
import { getSessionContext } from "@/lib/auth/session";
import { PRIVATE_BUCKETS, resolveStoragePath } from "@/lib/storage/local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Only these are shown inline; anything else is forced to download.
const INLINE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path: segments } = await params;
  const [rawBucket, ...rest] = segments;
  // Lowercase before the private check: on a case-insensitive disk "Business-Licenses" opens the
  // same folder as "business-licenses" but would otherwise skip the check.
  const bucket = rawBucket?.toLowerCase();
  if (!bucket || rest.length === 0) return new Response("Not found", { status: 404 });

  const isPrivate = PRIVATE_BUCKETS.has(bucket);
  if (isPrivate) {
    const ctx = await getSessionContext();
    if (!ctx || ctx.role !== "super-admin") {
      return new Response("Not found", { status: 404 });
    }
  }

  const full = resolveStoragePath(bucket, rest.join("/"));
  if (!full) return new Response("Not found", { status: 404 });

  let data: Buffer;
  try {
    data = await fs.readFile(full);
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const ext = full.split(".").pop()?.toLowerCase() ?? "";
  const contentType = INLINE_TYPES[ext];

  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": contentType ?? "application/octet-stream",
      "Content-Length": String(data.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": isPrivate ? "private, no-store" : "public, max-age=31536000, immutable",
      ...(contentType ? {} : { "Content-Disposition": "attachment" }),
    },
  });
}
