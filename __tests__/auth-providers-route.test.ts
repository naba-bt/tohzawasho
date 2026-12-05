import { afterEach, describe, expect, it } from "vitest";
import { GET } from "@/app/api/auth/providers/route";

// What the login page may offer, from the server settings. Booleans only: nothing about the settings behind them.
const KEYS = ["GOOGLE_LOGIN_ENABLED", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "OAUTH_FLOW_SECRET", "NEXT_PUBLIC_APP_URL", "GOOGLE_LOGIN_ROLES", "PASSWORD_LOGIN_ROLES"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});
const google = () => Object.assign(process.env, { GOOGLE_LOGIN_ENABLED: "true", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", OAUTH_FLOW_SECRET: "x".repeat(40), NEXT_PUBLIC_APP_URL: "https://app.test", GOOGLE_LOGIN_ROLES: "super-admin,platform-admin,restaurant-owner,restaurant-admin" });

describe("GET /api/auth/providers", () => {
  it("is all passwords, no Google, when nothing is set", async () => {
    for (const k of KEYS) delete process.env[k];
    expect(await (await GET()).json()).toEqual({ google: false, googleSignup: false, passwordSignup: true, passwordForOthers: true });
  });

  it("owners off, platform team still on a password: signup is Google, a reset still means something", async () => {
    google();
    process.env.PASSWORD_LOGIN_ROLES = "super-admin,platform-admin";
    expect(await (await GET()).json()).toEqual({ google: true, googleSignup: true, passwordSignup: false, passwordForOthers: true });
  });

  it("everyone but staff on Google: the super admin still has a password, so a reset still means something", async () => {
    google();
    process.env.PASSWORD_LOGIN_ROLES = "waiter,kitchen,bar";
    expect(await (await GET()).json()).toMatchObject({ google: true, passwordSignup: false, passwordForOthers: true });
  });

  it("says nothing about which roles or what the settings are", async () => {
    google();
    process.env.PASSWORD_LOGIN_ROLES = "super-admin";
    const text = JSON.stringify(await (await GET()).json());
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["google", "googleSignup", "passwordForOthers", "passwordSignup"]);
    expect(text).not.toMatch(/super-admin|restaurant|id|secret/i);
  });
});
