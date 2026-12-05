// lib/auth/google/oidc.ts
// The OpenID Connect side of Google sign-in: the authorization URL, the code exchange and ID-token
// verification. Verification uses `jose` (signature against Google's published keys, issuer, audience,
// expiry), then checks the nonce and a verified e-mail.
// https://developers.google.com/identity/openid-connect/openid-connect
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { pkceChallenge } from "@/lib/auth/google/crypto";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

/** Where the user is sent to approve. Only openid, email and profile are asked for. */
export function buildAuthUrl(input: { clientId: string; redirectUri: string; state: string; nonce: string; verifier: string; prompt?: "select_account" | "login"; maxAge?: number }): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: "openid email profile",
    state: input.state,
    nonce: input.nonce,
    code_challenge: pkceChallenge(input.verifier),
    code_challenge_method: "S256",
    // "login" makes Google ask for the person to sign in again, which is what a re-confirmation is for
    prompt: input.prompt ?? "select_account",
  });
  // "max_age" is the part Google cannot be talked out of: it makes Google ask again when the sign-in it holds is older,
  // and puts `auth_time` in the token, which the callback then checks (a person could drop `prompt=login` from the URL).
  if (input.maxAge !== undefined) params.set("max_age", String(input.maxAge));
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

/** Trades the one-time code (with the PKCE verifier) for tokens and returns the ID token. Throws on any failure. */
export async function exchangeCode(
  input: { code: string; verifier: string; clientId: string; clientSecret: string; redirectUri: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`token endpoint answered ${response.status}`);
  const body = (await response.json()) as { id_token?: unknown };
  if (typeof body.id_token !== "string" || !body.id_token) throw new Error("token response has no id_token");
  return body.id_token;
}

let remoteKeys: JWTVerifyGetKey | undefined;
/** Google's signing keys (fetched and cached by jose). Tests pass their own. */
export const googleKeys = (): JWTVerifyGetKey => (remoteKeys ??= createRemoteJWKSet(new URL(GOOGLE_JWKS_URL)));

export interface GoogleClaims {
  /** Google's stable user id. The only thing an account is matched on. */
  sub: string;
  email: string;
  /** The Workspace domain of the account, when it has one. */
  hostedDomain?: string;
}

/** Why a token was refused. Never shown to the user; logged without the token. */
export class IdTokenError extends Error {}

export async function verifyIdToken(
  idToken: string,
  expected: { clientId: string; nonce: string; maxAgeSeconds?: number },
  keys: JWTVerifyGetKey = googleKeys(),
): Promise<GoogleClaims> {
  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, keys, {
      issuer: GOOGLE_ISSUERS,
      audience: expected.clientId,
      algorithms: ["RS256"],
      clockTolerance: 5,
    }));
  } catch (error) {
    throw new IdTokenError(`id token rejected: ${(error as Error).message}`);
  }

  // A token issued to several audiences must name this client as the party it was issued to.
  if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== expected.clientId) {
    throw new IdTokenError("id token authorised party is not this client");
  }
  if (typeof payload.nonce !== "string" || payload.nonce !== expected.nonce) throw new IdTokenError("id token nonce does not match");
  if (typeof payload.sub !== "string" || !payload.sub) throw new IdTokenError("id token has no subject");
  if (typeof payload.email !== "string" || !payload.email) throw new IdTokenError("id token has no e-mail");
  // A re-confirmation needs the person to have signed in to Google just now, not a session Google already held.
  if (expected.maxAgeSeconds !== undefined) {
    const now = Math.floor(Date.now() / 1000);
    const authTime = payload.auth_time;
    if (typeof authTime !== "number" || !Number.isFinite(authTime)) throw new IdTokenError("id token has no auth_time");
    if (authTime > now + 30 || now - authTime > expected.maxAgeSeconds) throw new IdTokenError("sign-in at Google is not recent enough");
  }
  // Google sends a boolean; some libraries stringify it. Anything else is not verified.
  if (payload.email_verified !== true && payload.email_verified !== "true") throw new IdTokenError("e-mail is not verified");

  return {
    sub: payload.sub,
    email: payload.email.toLowerCase(),
    hostedDomain: typeof payload.hd === "string" ? payload.hd : undefined,
  };
}
