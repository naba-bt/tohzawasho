export const DEFAULT_MENU_IMAGE = "/default-food-img.png";
/** The same kind of picture with a glass, for drinks with no photo. */
export const DEFAULT_DRINK_IMAGE = "/default-drink-img.svg";

// A `blob:` address is a preview that only works in the browser tab that made it, never a saved photo. It is matched
// anywhere in the value: a stored one comes back from normalising as "/storage/v1/object/public/blob:...".
export function isTemporaryImageUrl(imageUrl?: string | null): boolean {
  return Boolean(imageUrl?.includes("blob:"));
}

// The photo to store with a dish: the newly uploaded one, or else the one already saved. Never the form's preview.
export function photoToSave(savedUrl?: string | null, uploadedUrl?: string | null): string {
  if (uploadedUrl) return uploadedUrl;
  return savedUrl && !isTemporaryImageUrl(savedUrl) ? savedUrl : DEFAULT_MENU_IMAGE;
}

function ensureHttpsForSupabase(url: string): string {
  if (url.startsWith("http://") && url.includes(".supabase.co")) {
    return `https://${url.slice("http://".length)}`;
  }
  return url;
}

// Files are served by this app. Empty means same origin; set NEXT_PUBLIC_STORAGE_BASE_URL
// only if they are ever moved to a CDN or object-storage host.
function getStorageBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_STORAGE_BASE_URL || "").replace(/\/$/, "");
}

function extractBucketPathFromPathname(pathname: string): string | null {
  const pathnameWithoutQuery = pathname.split(/[?#]/)[0] || "";
  const normalizedPath = pathnameWithoutQuery.replace(/^\/+/, "");

  const storagePrefix = "storage/v1/object/public/";
  if (normalizedPath.startsWith(storagePrefix)) {
    const bucketPath = normalizedPath.slice(storagePrefix.length);
    return bucketPath || null;
  }

  const objectPrefix = "object/public/";
  if (normalizedPath.startsWith(objectPrefix)) {
    const bucketPath = normalizedPath.slice(objectPrefix.length);
    return bucketPath || null;
  }

  const publicPrefix = "public/";
  if (normalizedPath.startsWith(publicPrefix)) {
    const bucketPath = normalizedPath.slice(publicPrefix.length);
    return bucketPath || null;
  }

  // Handle common malformed legacy values that were saved as bucket-relative paths
  // (e.g. "/menu-items/file.jpg" or "/business-images/menu-items/file.jpg").
  const directBucketPrefixes = [
    "menu-items/",
    "business-images/",
    "logos/",
    "covers/",
  ];

  for (const prefix of directBucketPrefixes) {
    if (normalizedPath.startsWith(prefix)) {
      return normalizedPath;
    }
  }

  return null;
}

function extractBucketPathFromAbsoluteUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return extractBucketPathFromPathname(parsed.pathname);
  } catch {
    return null;
  }
}

function buildPublicStorageUrl(pathOrBucketPath: string): string | null {
  const baseUrl = getStorageBaseUrl();

  // Accept both forms:
  // 1) "menu-items/file.jpg" (bucket/path)
  // 2) "file.jpg" (defaults to menu-items bucket)
  const normalized =
    extractBucketPathFromPathname(pathOrBucketPath) ||
    pathOrBucketPath.replace(/^\/+/, "");

  if (!normalized) return null;

  const withBucket = normalized.includes("/")
    ? normalized
    : `menu-items/${normalized}`;

  return `${baseUrl}/storage/v1/object/public/${withBucket}`;
}

export function normalizeMenuImageUrl(imageUrl?: string | null): string {
  const raw = (imageUrl || "").trim();
  if (!raw || isTemporaryImageUrl(raw)) return DEFAULT_MENU_IMAGE;

  if (raw.startsWith("//")) return `https:${raw}`;

  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    const secureUrl = ensureHttpsForSupabase(raw);
    const bucketPath = extractBucketPathFromAbsoluteUrl(secureUrl);

    if (bucketPath) {
      const rebuilt = buildPublicStorageUrl(bucketPath);
      return rebuilt || secureUrl;
    }

    return secureUrl;
  }

  if (raw.startsWith("/")) {
    const bucketPath = extractBucketPathFromPathname(raw);
    if (bucketPath) {
      return buildPublicStorageUrl(bucketPath) || DEFAULT_MENU_IMAGE;
    }
    return raw;
  }

  const maybeStorageUrl = buildPublicStorageUrl(raw);
  return maybeStorageUrl || DEFAULT_MENU_IMAGE;
}

export function getDefaultMenuImage(): string {
  return DEFAULT_MENU_IMAGE;
}

// True when a normalized menu image URL points at a real uploaded photo rather than
// the placeholder, so the customer menu can lay out photo-less dishes as text rows.
export function hasMenuPhoto(normalizedUrl?: string | null): boolean {
  return Boolean(normalizedUrl) && normalizedUrl !== DEFAULT_MENU_IMAGE;
}
