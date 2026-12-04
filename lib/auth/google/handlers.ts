// lib/auth/google/handlers.ts
// The four Google sign-in endpoints, as plain functions the route files hand their requests to:
//   startGoogleSignIn      GET  /api/auth/google/start     send a signed-out visitor to Google
//   linkGoogleAccount      POST /api/auth/google/link      a signed-in user (who just re-entered their password) starts linking
//   handleGoogleCallback   GET  /api/auth/google/callback  Google sends the user back here
//   googleAccountStatus    GET  /api/auth/google/status    what the account screen shows
//
// What this phase (3a) does and does not do: it signs in and links ACCOUNTS THAT ALREADY EXIST. A Google account
// is found by its stable `sub`, never by e-mail. An unknown Google account creates nothing; it gets a plain
// "not linked" message. Invites and Google signup are phase 3b.
// docs/plans/rbac-google-oauth-and-roles.md, section 5, phase 3.
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { authenticate, createSession, getSessionUser, SESSION_COOKIE } from "@/lib/auth/session";
import { clearAttempts, clientIp, recordAttempt, retryAfterSeconds } from "@/lib/auth/rate-limit";
import { landingPath, accountPath } from "@/lib/auth/landing";
import { query, queryOne } from "@/lib/db";
import { googleRedirectUri, isGoogleConfigured, mayUseGoogle, platformDomainAllows } from "@/lib/auth/google/config";
import { sha256Hex } from "@/lib/auth/google/crypto";
import {
  consumeFlow,
  createFlow,
  findIdentityBySubject,
  findIdentityForUser,
  FLOW_COOKIE_PATH,
  FLOW_COOKIE_SECONDS,
  flowCookieName,
  linkIdentity,
  recordGoogleSignIn,
  type StartedFlow,
} from "@/lib/auth/google/flows";
import { buildAuthUrl, exchangeCode, verifyIdToken } from "@/lib/auth/google/oidc";

interface Settings {
  clientId: string;
  clientSecret: string;
  flowSecret: string;
}

function settings(): Settings | null {
  if (!isGoogleConfigured()) return null;
  return {
    clientId: process.env.GOOGLE_CLIENT_ID as string,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
    flowSecret: process.env.OAUTH_FLOW_SECRET as string,
  };
}

// Same rule as the session cookie (lib/auth/session.ts): COOKIE_SECURE=false lets a test server without HTTPS work.
const cookieSecure = () => process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false";

/** Redirects stay on the app's public address: behind the proxy request.url can carry the container's port. */
const appUrl = (request: NextRequest, path: string) => new URL(path, process.env.NEXT_PUBLIC_APP_URL || request.url);

const loginError = (request: NextRequest, code: string) => NextResponse.redirect(appUrl(request, `/login?error=${code}`));

function setFlowCookie(response: NextResponse, flow: StartedFlow): void {
  response.cookies.set(flowCookieName(flow.state), flow.browserToken, {
    httpOnly: true,
    sameSite: "lax", // the callback is a top-level GET from Google, which a lax cookie accompanies
    secure: cookieSecure(),
    path: FLOW_COOKIE_PATH,
    maxAge: FLOW_COOKIE_SECONDS,
  });
}

function clearFlowCookie(response: NextResponse, state: string): NextResponse {
  response.cookies.set(flowCookieName(state), "", { httpOnly: true, sameSite: "lax", secure: cookieSecure(), path: FLOW_COOKIE_PATH, maxAge: 0 });
  return response;
}

const json = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status });

// --- start --------------------------------------------------------------------------------------------------

export async function startGoogleSignIn(request: NextRequest): Promise<NextResponse> {
  const config = settings();
  if (!config) return loginError(request, "google_disabled");

  const ip = clientIp(request.headers);
  if ((await retryAfterSeconds("google_start_ip", ip)) > 0) return loginError(request, "google_busy");
  await recordAttempt("google_start_ip", ip);

  const flow = await createFlow({ purpose: "sign-in", secret: config.flowSecret });
  const response = NextResponse.redirect(
    buildAuthUrl({ clientId: config.clientId, redirectUri: googleRedirectUri(), state: flow.state, nonce: flow.nonce, verifier: flow.verifier }),
  );
  setFlowCookie(response, flow);
  return response;
}

// --- link ---------------------------------------------------------------------------------------------------

/**
 * Starts linking a Google account to the SIGNED-IN account. The password is asked for again, now: being signed in
 * (a left-open laptop, a stolen cookie) is not enough to attach a login method to an account. The password check
 * shares the sign-in throttle, so this cannot be used to guess it.
 */
export async function linkGoogleAccount(request: NextRequest): Promise<NextResponse> {
  const config = settings();
  if (!config) return json({ success: false, error: "Google sign-in is not available" }, 404);

  const user = await getSessionUser();
  if (!user) return json({ success: false, error: "User not authenticated" }, 401);

  const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
  const password = typeof body?.password === "string" ? body.password : "";
  if (!password) return json({ success: false, error: "Enter your password to continue" }, 400);

  const profile = await queryOne<{ role: string; status: string }>("SELECT role, status FROM user_profiles WHERE id = $1", [user.id]);
  if (!profile || profile.status !== "approved" || !mayUseGoogle(profile.role)) {
    return json({ success: false, error: "Google sign-in is not available for this account" }, 403);
  }
  if (await findIdentityForUser(user.id)) {
    return json({ success: false, error: "A Google account is already linked to this account" }, 409);
  }

  const ip = clientIp(request.headers);
  const accountKey = user.email.toLowerCase();
  const wait = Math.max(await retryAfterSeconds("login_ip", ip), await retryAfterSeconds("login_account", accountKey));
  if (wait > 0) {
    return NextResponse.json(
      { success: false, error: "Too many failed attempts. Please try again later.", rateLimited: true },
      { status: 429, headers: { "Retry-After": String(wait) } },
    );
  }
  const confirmed = await authenticate(user.email, password);
  if (!confirmed || confirmed.id !== user.id) {
    await recordAttempt("login_ip", ip);
    await recordAttempt("login_account", accountKey);
    return json({ success: false, error: "Incorrect password" }, 401);
  }
  await clearAttempts("login_account", accountKey);

  const flow = await createFlow({ purpose: "link", userId: user.id, secret: config.flowSecret });
  const response = json({
    success: true,
    url: buildAuthUrl({ clientId: config.clientId, redirectUri: googleRedirectUri(), state: flow.state, nonce: flow.nonce, verifier: flow.verifier }),
  });
  setFlowCookie(response, flow);
  return response;
}

// --- callback -----------------------------------------------------------------------------------------------

export async function handleGoogleCallback(request: NextRequest): Promise<NextResponse> {
  const config = settings();
  if (!config) return loginError(request, "google_disabled");

  const ip = clientIp(request.headers);
  if ((await retryAfterSeconds("google_callback_ip", ip)) > 0) return loginError(request, "google_busy");
  await recordAttempt("google_callback_ip", ip);

  const params = request.nextUrl.searchParams;
  const state = params.get("state") ?? "";
  const code = params.get("code") ?? "";
  // Whatever happens next, this flow's cookie is finished with.
  const finish = (response: NextResponse) => (state ? clearFlowCookie(response, state) : response);
  const failed = (errorCode: string) => finish(loginError(request, errorCode));

  if (params.get("error")) return failed("google_denied"); // the user said no, or Google refused
  const browserToken = state ? request.cookies.get(flowCookieName(state))?.value : undefined;
  if (!code || !state || !browserToken) return failed("google_expired");

  // Needs the state AND this browser's cookie, and uses the flow up atomically.
  const flow = await consumeFlow(state, browserToken, config.flowSecret);
  if (!flow) return failed("google_expired");

  let claims;
  try {
    const idToken = await exchangeCode({
      code,
      verifier: flow.verifier,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: googleRedirectUri(),
    });
    claims = await verifyIdToken(idToken, { clientId: config.clientId, nonce: flow.nonce });
  } catch (error) {
    console.error("[google] sign-in refused:", (error as Error).message);
    return failed("google_failed");
  }

  if (flow.purpose === "link") return finish(await completeLink(request, flow.userId, claims));
  if (flow.purpose === "sign-in") return finish(await completeSignIn(request, claims));
  return failed("google_not_invited"); // invite and signup flows arrive with phase 3b; nothing is created here
}

type Claims = Awaited<ReturnType<typeof verifyIdToken>>;

async function completeLink(request: NextRequest, flowUserId: string | null, claims: Claims): Promise<NextResponse> {
  // The account that started the link must be the one signed in now. Never link to whoever happens to be here.
  const user = await getSessionUser();
  if (!user || !flowUserId || user.id !== flowUserId) return loginError(request, "google_session");

  const profile = await queryOne<{ role: string; status: string }>("SELECT role, status FROM user_profiles WHERE id = $1", [user.id]);
  const back = (result: string) => NextResponse.redirect(appUrl(request, `${accountPath(profile?.role ?? "")}?google=${result}`));
  if (!profile || profile.status !== "approved" || !mayUseGoogle(profile.role)) return back("not_allowed");
  if (!platformDomainAllows(profile.role, claims.hostedDomain)) return back("not_allowed");

  const result = await linkIdentity({ userId: user.id, subject: claims.sub, email: claims.email });
  if (result === "linked") return back("linked");
  return back(result === "subject_in_use" ? "in_use" : "already_linked");
}

async function completeSignIn(request: NextRequest, claims: Claims): Promise<NextResponse> {
  const identity = await findIdentityBySubject(claims.sub);
  if (!identity) return loginError(request, "google_not_linked"); // no account is created or matched by e-mail

  const profile = await queryOne<{ role: string; status: string; first_login: boolean }>(
    "SELECT role, status, first_login FROM user_profiles WHERE id = $1",
    [identity.userId],
  );
  if (!profile || profile.status !== "approved") return loginError(request, "google_not_approved");
  // A known identity still needs today's role and domain policy: an account whose role was changed or whose
  // access was switched off cannot sign in just because it linked Google once.
  if (!mayUseGoogle(profile.role) || !platformDomainAllows(profile.role, claims.hostedDomain)) {
    return loginError(request, "google_not_allowed");
  }

  // Replace any session this browser already has, instead of leaving it behind.
  const oldToken = (await cookies()).get(SESSION_COOKIE)?.value;
  if (oldToken) await query("DELETE FROM sessions WHERE token_hash = $1", [sha256Hex(oldToken)]);
  await createSession(identity.userId);
  await recordGoogleSignIn(identity.id);

  return NextResponse.redirect(appUrl(request, landingPath(profile)));
}

// --- status -------------------------------------------------------------------------------------------------

/** What the account screen needs: is Google available, may this account use it, is it linked. */
export async function googleAccountStatus(): Promise<NextResponse> {
  const user = await getSessionUser();
  if (!user) return json({ success: false, error: "User not authenticated" }, 401);
  const profile = await queryOne<{ role: string }>("SELECT role FROM user_profiles WHERE id = $1", [user.id]);
  const identity = await findIdentityForUser(user.id);
  return json({
    success: true,
    configured: isGoogleConfigured(),
    eligible: mayUseGoogle(profile?.role),
    linked: !!identity,
    email: identity?.email ?? null,
  });
}
