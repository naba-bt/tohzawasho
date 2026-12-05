import { generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret, pkceChallenge, randomToken, sha256Hex } from "@/lib/auth/google/crypto";
import {
  googleLoginRoles,
  googleRedirectUri,
  isGoogleConfigured,
  mayUseGoogle,
  platformDomainAllows,
} from "@/lib/auth/google/config";
import { buildAuthUrl, exchangeCode, GOOGLE_TOKEN_URL, IdTokenError, verifyIdToken } from "@/lib/auth/google/oidc";

// The pieces of Google sign-in that need no database: PKCE and the encrypted verifier, the settings and role
// rules, the authorization URL, and ID-token verification. Tokens are signed with a key made here and checked
// through a key resolver that serves its public half, so every rejection can be tried without Google.

const CLIENT_ID = "client-123.apps.googleusercontent.com";
const NONCE = "nonce-abc";

describe("crypto helpers", () => {
  it("makes unguessable, different tokens", () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
    expect(randomToken(48)).toHaveLength(64);
  });

  it("computes the PKCE challenge of the RFC 7636 example", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("hashes with sha-256", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  const secret = "s".repeat(40);

  it("encrypts so the verifier is not readable in the table, and decrypts it back", () => {
    const blob = encryptSecret("my-verifier", secret);
    expect(blob.startsWith("v1.")).toBe(true);
    expect(blob).not.toContain("my-verifier");
    expect(decryptSecret(blob, secret)).toBe("my-verifier");
    expect(encryptSecret("my-verifier", secret)).not.toBe(blob); // a fresh iv each time
  });

  it("refuses a changed value, a different secret and garbage", () => {
    const blob = encryptSecret("my-verifier", secret);
    const parts = blob.split(".");
    const tampered = [...parts.slice(0, 3), Buffer.from("x" + Buffer.from(parts[3], "base64url").toString("latin1").slice(1), "latin1").toString("base64url")].join(".");
    expect(() => decryptSecret(tampered, secret)).toThrow();
    expect(() => decryptSecret(blob, "t".repeat(40))).toThrow();
    expect(() => decryptSecret("nonsense", secret)).toThrow();
  });
});

describe("settings and role rules", () => {
  const on = {
    GOOGLE_LOGIN_ENABLED: "true",
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_CLIENT_SECRET: "secret",
    OAUTH_FLOW_SECRET: "k".repeat(32),
    NEXT_PUBLIC_APP_URL: "https://app.example.test/",
    GOOGLE_LOGIN_ROLES: "super-admin, restaurant-owner",
  };

  it("is off unless the switch is exactly 'true' and every setting is present", () => {
    expect(isGoogleConfigured({})).toBe(false);
    expect(isGoogleConfigured(on)).toBe(true);
    expect(isGoogleConfigured({ ...on, GOOGLE_LOGIN_ENABLED: "1" })).toBe(false);
    expect(isGoogleConfigured({ ...on, GOOGLE_LOGIN_ENABLED: "TRUE" })).toBe(false);
    for (const missing of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "NEXT_PUBLIC_APP_URL"]) {
      expect(isGoogleConfigured({ ...on, [missing]: "" })).toBe(false);
    }
    expect(isGoogleConfigured({ ...on, OAUTH_FLOW_SECRET: "too-short" })).toBe(false);
  });

  it("lets only the listed roles use it, and never staff, whatever the list says", () => {
    expect(googleLoginRoles(on)).toEqual(["super-admin", "restaurant-owner"]);
    const everyone = { ...on, GOOGLE_LOGIN_ROLES: "super-admin,waiter,kitchen,bar,restaurant-owner,made-up" };
    expect(googleLoginRoles(everyone)).toEqual(["super-admin", "restaurant-owner"]);
    for (const staff of ["waiter", "kitchen", "bar"]) expect(mayUseGoogle(staff, everyone)).toBe(false);
    expect(mayUseGoogle("restaurant-owner", on)).toBe(true);
    expect(mayUseGoogle("platform-admin", on)).toBe(false); // not listed
    expect(googleLoginRoles({ ...on, GOOGLE_LOGIN_ROLES: "" })).toEqual([]);
  });

  it("refuses an unknown or missing role and a switched-off setup", () => {
    expect(mayUseGoogle(undefined, on)).toBe(false);
    expect(mayUseGoogle(null, on)).toBe(false);
    expect(mayUseGoogle("made-up", on)).toBe(false);
    expect(mayUseGoogle("restaurant-owner", { ...on, GOOGLE_LOGIN_ENABLED: "false" })).toBe(false);
  });

  it("checks the Workspace domain for platform roles only, and only when one is set", () => {
    expect(platformDomainAllows("super-admin", undefined, {})).toBe(true); // no domain configured: no check
    const withDomain = { GOOGLE_PLATFORM_DOMAIN: "Example.test" };
    expect(platformDomainAllows("super-admin", "example.test", withDomain)).toBe(true);
    expect(platformDomainAllows("super-admin", "other.test", withDomain)).toBe(false);
    expect(platformDomainAllows("super-admin", undefined, withDomain)).toBe(false);
    expect(platformDomainAllows("platform-admin", "other.test", withDomain)).toBe(false);
    expect(platformDomainAllows("restaurant-owner", "other.test", withDomain)).toBe(true); // restaurant roles are not platform
  });

  it("builds the redirect URI from the app URL without a double slash", () => {
    expect(googleRedirectUri(on)).toBe("https://app.example.test/api/auth/google/callback");
  });
});

describe("authorization URL", () => {
  it("asks only for openid, email and profile, with state, nonce and an S256 challenge", () => {
    const url = new URL(
      buildAuthUrl({ clientId: CLIENT_ID, redirectUri: "https://app.example.test/api/auth/google/callback", state: "st", nonce: NONCE, verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk" }),
    );
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: "https://app.example.test/api/auth/google/callback",
      scope: "openid email profile",
      state: "st",
      nonce: NONCE,
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      prompt: "select_account",
    });
  });
});

describe("code exchange", () => {
  const input = { code: "c", verifier: "v", clientId: CLIENT_ID, clientSecret: "shh", redirectUri: "https://app.example.test/cb" };

  it("posts the code with the PKCE verifier and returns the ID token", async () => {
    const fake = vi.fn(async () => new Response(JSON.stringify({ id_token: "the.id.token", access_token: "x" }), { status: 200 }));
    expect(await exchangeCode(input, fake as unknown as typeof fetch)).toBe("the.id.token");
    const [url, init] = fake.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(GOOGLE_TOKEN_URL);
    const body = new URLSearchParams(init.body as URLSearchParams);
    expect(Object.fromEntries(body)).toMatchObject({ grant_type: "authorization_code", code: "c", code_verifier: "v", client_id: CLIENT_ID });
  });

  it("fails on an error answer or a response without an ID token", async () => {
    await expect(exchangeCode(input, (async () => new Response("{}", { status: 400 })) as unknown as typeof fetch)).rejects.toThrow();
    await expect(exchangeCode(input, (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch)).rejects.toThrow(/id_token/);
  });
});

describe("ID token verification", () => {
  let privateKey: CryptoKey;
  let otherKey: CryptoKey;
  let keys: JWTVerifyGetKey;

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    otherKey = (await generateKeyPair("RS256")).privateKey;
    keys = async () => pair.publicKey;
  });

  const sign = (claims: Record<string, unknown>, options: { key?: CryptoKey; issuer?: string; audience?: string | string[]; expires?: string | number } = {}) =>
    new SignJWT({ nonce: NONCE, email: "Owner@Example.Test", email_verified: true, ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject("sub-1")
      .setIssuer(options.issuer ?? "https://accounts.google.com")
      .setAudience(options.audience ?? CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime(options.expires ?? "5m")
      .sign(options.key ?? privateKey);

  const verify = (token: string) => verifyIdToken(token, { clientId: CLIENT_ID, nonce: NONCE }, keys);

  it("accepts a good token and returns the subject and lowercased e-mail", async () => {
    expect(await verify(await sign({}))).toEqual({ sub: "sub-1", email: "owner@example.test", hostedDomain: undefined });
  });

  it("returns the hosted domain when Google sends one", async () => {
    expect((await verify(await sign({ hd: "example.test" }))).hostedDomain).toBe("example.test");
  });

  it("accepts the other issuer spelling Google uses", async () => {
    expect((await verify(await sign({}, { issuer: "accounts.google.com" }))).sub).toBe("sub-1");
  });

  it.each([
    ["a token signed by another key", () => sign({}, { key: otherKey })],
    ["the wrong issuer", () => sign({}, { issuer: "https://evil.example" })],
    ["another client's audience", () => sign({}, { audience: "someone-else" })],
    ["an expired token", () => sign({}, { expires: Math.floor(Date.now() / 1000) - 3600 })],
    ["a different nonce", () => sign({ nonce: "other" })],
    ["no nonce", () => sign({ nonce: undefined })],
    ["an unverified e-mail", () => sign({ email_verified: false })],
    ["a missing e-mail_verified", () => sign({ email_verified: undefined })],
    ["no e-mail", () => sign({ email: undefined })],
    ["several audiences without our authorised party", () => sign({}, { audience: [CLIENT_ID, "other"] })],
  ])("refuses %s", async (_label, make) => {
    await expect(verify(await make())).rejects.toBeInstanceOf(IdTokenError);
  });

  it("with maxAgeSeconds, wants a recent auth_time and refuses an old, future or missing one", async () => {
    const recent = (token: string) => verifyIdToken(token, { clientId: CLIENT_ID, nonce: NONCE, maxAgeSeconds: 120 }, keys);
    const now = Math.floor(Date.now() / 1000);
    expect((await recent(await sign({ auth_time: now - 10 }))).sub).toBe("sub-1");
    for (const claims of [{ auth_time: now - 3600 }, { auth_time: now + 3600 }, { auth_time: "yesterday" }, {}]) {
      await expect(recent(await sign(claims)), JSON.stringify(claims)).rejects.toBeInstanceOf(IdTokenError);
    }
    expect((await verify(await sign({}))).sub).toBe("sub-1"); // an ordinary sign-in does not ask for it
  });

  it("builds a max_age into the URL when asked", () => {
    const url = new URL(buildAuthUrl({ clientId: CLIENT_ID, redirectUri: "https://app.example.test/cb", state: "st", nonce: NONCE, verifier: "v".repeat(43), prompt: "login", maxAge: 0 }));
    expect(url.searchParams.get("max_age")).toBe("0");
    expect(new URL(buildAuthUrl({ clientId: CLIENT_ID, redirectUri: "https://app.example.test/cb", state: "st", nonce: NONCE, verifier: "v".repeat(43) })).searchParams.has("max_age")).toBe(false);
  });

  it("accepts several audiences when we are the authorised party", async () => {
    expect((await verify(await sign({ azp: CLIENT_ID }, { audience: [CLIENT_ID, "other"] }))).sub).toBe("sub-1");
  });

  it("refuses a token with no subject", async () => {
    const token = await new SignJWT({ nonce: NONCE, email: "a@b.test", email_verified: true })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer("https://accounts.google.com")
      .setAudience(CLIENT_ID)
      .setExpirationTime("5m")
      .sign(privateKey);
    await expect(verify(token)).rejects.toBeInstanceOf(IdTokenError);
  });

  it("refuses an unsigned token and one that is not a token", async () => {
    const unsigned = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", aud: CLIENT_ID, sub: "x", nonce: NONCE, email: "a@b.test", email_verified: true })).toString("base64url")}.`;
    await expect(verify(unsigned)).rejects.toBeInstanceOf(IdTokenError);
    await expect(verify("not-a-jwt")).rejects.toBeInstanceOf(IdTokenError);
  });
});
