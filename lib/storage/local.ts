// lib/storage/local.ts
// Local-disk file storage with the small slice of the Supabase Storage API this app uses
// (upload, getPublicUrl, remove), so call sites stay unchanged. Files live under STORAGE_DIR
// as <bucket>/<path> and are served by app/storage/v1/object/public/[...path]/route.ts.
// URLs keep the Supabase shape and are relative, so they survive a domain change.
import { promises as fs } from "fs";
import path from "path";

export const PUBLIC_URL_PREFIX = "/storage/v1/object/public";
/** Buckets only a super-admin may read (business licence documents). */
export const PRIVATE_BUCKETS = new Set(["business-licenses"]);

// Bucket names are lowercase. Callers lowercase first; keeping this case-sensitive means an
// upper-case name can never reach a file on a case-insensitive disk (macOS, Windows).
const BUCKET_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

function storageRoot(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || "./storage-data");
}

/** Map bucket + path to a file inside the storage root, or null if it would escape it. */
export function resolveStoragePath(bucket: string, filePath: string): string | null {
  bucket = bucket.toLowerCase();
  if (!BUCKET_RE.test(bucket)) return null;

  const segments = filePath.split("/").filter((s) => s !== "");
  if (segments.length === 0) return null;
  if (segments.some((s) => s === "." || s === ".." || s.includes("\\") || s.includes("\0"))) {
    return null;
  }

  const root = storageRoot();
  const full = path.join(root, bucket, ...segments);
  return full.startsWith(root + path.sep) ? full : null;
}

/**
 * Bucket-relative file path from a stored public URL (relative, local, or an old Supabase URL),
 * or null if the URL is not a storage URL.
 */
export function extractStoragePath(url: string): string | null {
  if (!url) return null;
  let pathname: string;
  try {
    pathname = new URL(url, "http://local").pathname;
  } catch {
    return null;
  }

  const parts = pathname.split("/");
  const publicIndex = parts.indexOf("public");
  if (publicIndex === -1 || publicIndex >= parts.length - 2) return null;

  const rest = parts.slice(publicIndex + 2).join("/");
  if (!rest) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

type UploadBody = ArrayBuffer | ArrayBufferView | Blob;
type UploadResult =
  | { data: { path: string }; error: null }
  | { data: null; error: { message: string } };

async function toBuffer(body: UploadBody): Promise<Buffer> {
  if (body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  return Buffer.from(body);
}

export function localStorageBucket(bucket: string) {
  return {
    async upload(
      filePath: string,
      body: UploadBody,
      options?: { contentType?: string; cacheControl?: string; upsert?: boolean },
    ): Promise<UploadResult> {
      const full = resolveStoragePath(bucket, filePath);
      if (!full) return { data: null, error: { message: "Invalid file path" } };

      try {
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, await toBuffer(body), {
          flag: options?.upsert ? "w" : "wx",
        });
        return { data: { path: filePath }, error: null };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") {
          return { data: null, error: { message: "The resource already exists" } };
        }
        return { data: null, error: { message: (e as Error).message } };
      }
    },

    getPublicUrl(filePath: string): { data: { publicUrl: string } } {
      const encoded = filePath
        .split("/")
        .filter(Boolean)
        .map(encodeURIComponent)
        .join("/");
      return { data: { publicUrl: `${PUBLIC_URL_PREFIX}/${bucket}/${encoded}` } };
    },

    async remove(paths: string[]): Promise<{ error: { message: string } | null }> {
      for (const p of paths) {
        const full = resolveStoragePath(bucket, p);
        if (!full) return { error: { message: "Invalid file path" } };
        try {
          await fs.unlink(full);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
            return { error: { message: (e as Error).message } };
          }
        }
      }
      return { error: null };
    },
  };
}
