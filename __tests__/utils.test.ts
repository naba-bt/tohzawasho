import { afterEach, describe, expect, it, vi } from "vitest";
import { BANK_OPTIONS } from "@/lib/types/order";
import {
  getDefaultMenuImage,
  normalizeMenuImageUrl,
  isTemporaryImageUrl,
  photoToSave,
} from "@/lib/utils/image-url";
import {
  checkPasswordStrength,
  getPasswordValidationErrors,
  isPasswordStrong,
} from "@/lib/utils/password";

describe("password utils", () => {
  it("scores strength by requirements met", () => {
    expect(checkPasswordStrength("").strength).toBe("Very Weak");
    expect(checkPasswordStrength("abc").strength).toBe("Weak");
    expect(checkPasswordStrength("Abc1").strength).toBe("Fair");
    expect(checkPasswordStrength("Abcdefg1").strength).toBe("Good");
    expect(checkPasswordStrength("Abcdefg1!").strength).toBe("Strong");
    expect(checkPasswordStrength("Abcdefg1!").percentage).toBe(100);
  });

  it("isPasswordStrong requires all five rules", () => {
    expect(isPasswordStrong("Abcdefg1!")).toBe(true);
    expect(isPasswordStrong("Abcdefg1")).toBe(false);
  });

  it("lists every missing rule", () => {
    expect(getPasswordValidationErrors("a")).toHaveLength(4);
    expect(getPasswordValidationErrors("Abcdefg1!")).toEqual([]);
  });
});

describe("BANK_OPTIONS", () => {
  it("keeps Cash first (matches the DB check constraint)", () => {
    expect(BANK_OPTIONS[0]).toBe("Cash");
    expect(new Set(BANK_OPTIONS).size).toBe(BANK_OPTIONS.length);
  });
});

describe("temporary photo addresses", () => {
  const blob = "blob:https://example.test/9cc91f41";
  const saved = "/storage/v1/object/public/menu-items/a.jpg";

  it("shows the placeholder for a stored blob: address, raw or already rewritten", () => {
    for (const value of [blob, `/storage/v1/object/public/${blob}`]) {
      expect(isTemporaryImageUrl(value), value).toBe(true);
      expect(normalizeMenuImageUrl(value), value).toBe(getDefaultMenuImage());
    }
  });

  it("keeps the saved photo when the upload failed", () => {
    expect(photoToSave(saved, undefined)).toBe(saved);
  });

  it("takes the uploaded photo when there is one", () => {
    expect(photoToSave(saved, "/storage/v1/object/public/menu-items/b.jpg")).toBe("/storage/v1/object/public/menu-items/b.jpg");
  });

  it("falls back to the placeholder for a new dish or a saved blob: address", () => {
    for (const value of [undefined, null, "", blob]) expect(photoToSave(value, undefined)).toBe(getDefaultMenuImage());
  });
});

describe("normalizeMenuImageUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Uploaded files are served by this app, so URLs are relative unless a storage base URL
  // (CDN, object storage) is configured.
  const STORAGE_BASE = "https://files.example.com";

  it("falls back to the default image for empty values", () => {
    expect(normalizeMenuImageUrl(null)).toBe(getDefaultMenuImage());
    expect(normalizeMenuImageUrl("   ")).toBe(getDefaultMenuImage());
  });

  it("adds https to protocol-relative URLs", () => {
    expect(normalizeMenuImageUrl("//cdn.example.com/a.jpg")).toBe(
      "https://cdn.example.com/a.jpg",
    );
  });

  it("rewrites old Supabase storage URLs onto this app's storage", () => {
    expect(
      normalizeMenuImageUrl(
        "http://old.supabase.co/storage/v1/object/public/menu-items/a.jpg",
      ),
    ).toBe("/storage/v1/object/public/menu-items/a.jpg");
  });

  it("maps bucket-relative and bare paths to public storage URLs", () => {
    expect(normalizeMenuImageUrl("/menu-items/a.jpg")).toBe(
      "/storage/v1/object/public/menu-items/a.jpg",
    );
    expect(normalizeMenuImageUrl("a.jpg")).toBe(
      "/storage/v1/object/public/menu-items/a.jpg",
    );
  });

  it("prefixes the configured storage base URL when one is set", () => {
    vi.stubEnv("NEXT_PUBLIC_STORAGE_BASE_URL", `${STORAGE_BASE}/`);
    expect(
      normalizeMenuImageUrl(
        "https://old.supabase.co/storage/v1/object/public/menu-items/a.jpg",
      ),
    ).toBe(`${STORAGE_BASE}/storage/v1/object/public/menu-items/a.jpg`);
    expect(normalizeMenuImageUrl("a.jpg")).toBe(
      `${STORAGE_BASE}/storage/v1/object/public/menu-items/a.jpg`,
    );
  });

  it("leaves local public assets and external URLs alone", () => {
    expect(normalizeMenuImageUrl("/default-food-img.png")).toBe(
      "/default-food-img.png",
    );
    expect(normalizeMenuImageUrl("https://example.com/x.png")).toBe(
      "https://example.com/x.png",
    );
  });
});
