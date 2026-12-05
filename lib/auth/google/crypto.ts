// lib/auth/google/crypto.ts
// Small, pure helpers for the Google sign-in flow. No database, no Next imports.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

/** An unguessable URL-safe token (32 random bytes by default). */
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");

export const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

/** PKCE S256 challenge for a verifier (RFC 7636, section 4.2). */
export const pkceChallenge = (verifier: string): string =>
  createHash("sha256").update(verifier).digest("base64url");

const keyFrom = (secret: string): Buffer => createHash("sha256").update(secret).digest();

/**
 * Encrypts a short secret (the PKCE verifier) so a read of the oauth_flows table alone does not reveal it.
 * AES-256-GCM; the output is `v1.<iv>.<tag>.<ciphertext>`, each part base64url.
 */
export function encryptSecret(plain: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** Reverses encryptSecret. Throws when the value was changed or the secret is different. */
export function decryptSecret(blob: string, secret: string): string {
  const [version, iv, tag, body] = blob.split(".");
  if (version !== "v1" || !iv || !tag || !body) throw new Error("unreadable secret");
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(secret), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}
