const DEFAULT_MENU_IMAGE = "/default-food-img.png";

function ensureHttpsForSupabase(url: string): string {
  if (url.startsWith("http://") && url.includes(".supabase.co")) {
    return `https://${url.slice("http://".length)}`;
  }
  return url;
}

function buildPublicStorageUrl(pathOrBucketPath: string): string | null {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
  if (!supabaseUrl) return null;

  // Accept both forms:
  // 1) "menu-items/file.jpg" (bucket/path)
  // 2) "file.jpg" (defaults to menu-items bucket)
  const normalized = pathOrBucketPath.replace(/^\/+/, "");
  const withBucket = normalized.includes("/")
    ? normalized
    : `menu-items/${normalized}`;

  return `${supabaseUrl}/storage/v1/object/public/${withBucket}`;
}

export function normalizeMenuImageUrl(imageUrl?: string | null): string {
  const raw = (imageUrl || "").trim();
  if (!raw) return DEFAULT_MENU_IMAGE;

  if (raw.startsWith("/")) return raw;
  if (raw.startsWith("//")) return `https:${raw}`;

  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    return ensureHttpsForSupabase(raw);
  }

  const maybeStorageUrl = buildPublicStorageUrl(raw);
  return maybeStorageUrl || DEFAULT_MENU_IMAGE;
}

export function getDefaultMenuImage(): string {
  return DEFAULT_MENU_IMAGE;
}
