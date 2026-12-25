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
import { createSession, getSessionUser, markSessionConfirmed, SESSION_COOKIE } from "@/lib/auth/session";
import { isSameOrigin } from "@/lib/auth/origin";
import { confirmPassword } from "@/lib/auth/reauth";
import { clientIp, recordAttempt, retryAfterSeconds } from "@/lib/auth/rate-limit";
import { landingPath, accountPath } from "@/lib/auth/landing";
import { query, queryOne } from "@/lib/db";
import { recordLoginFailure, recordLoginSuccess, recordReauth, securityContext, subjectOf } from "@/lib/audit/security";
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
import { acceptInvite, findOpenInvite } from "@/lib/auth/invites";
import { completeRecovery, findOpenRecovery } from "@/lib/auth/recovery";
import { isAdminRolesEnabled } from "@/lib/auth/permissions";
import { staffRefusal } from "@/lib/plans/subscription";
import { confirmSignupWithGoogle, DRAFT_COOKIE, DRAFT_COOKIE_PATH, findDraft, googleSignupAvailable, parseDraftCookie } from "@/lib/auth/signup-drafts";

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
  // This is a plain GET that counts against the visitor's address, so another site must not be able to send people here
  // (an <img>, a redirect, a script) and use up a restaurant's shared address quota. Our own pages and a typed address
  // are never "cross-site"; browsers that do not send the header are let through as before.
  if (request.headers.get("sec-fetch-site") === "cross-site") return loginError(request, "google_failed");

  const ip = clientIp(request.headers);
  if ((await retryAfterSeconds("google_start_ip", ip)) > 0) return loginError(request, "google_busy");
  await recordAttempt("google_start_ip", ip);

  // An invitation link carries its token here. It is checked now (an old or revoked link is told so at once) and
  // the flow is bound to that invitation; acceptance re-checks everything when Google sends the user back.
  const inviteToken = request.nextUrl.searchParams.get("invite");
  let inviteId: string | undefined;
  if (inviteToken !== null) {
    const invite = await findOpenInvite(inviteToken);
    if (!invite) return loginError(request, "invite_invalid");
    if (!isAdminRolesEnabled() || !mayUseGoogle(invite.role)) return loginError(request, "invite_unavailable");
    inviteId = invite.id;
  }

  // A new restaurant signing up: only the browser that filled in the form (it holds the draft's secret) can start this.
  const wantsSignup = request.nextUrl.searchParams.get("signup") !== null;
  let signupId: string | undefined;
  if (wantsSignup) {
    if (inviteId) return loginError(request, "google_failed");
    const cookie = parseDraftCookie(request.cookies.get(DRAFT_COOKIE)?.value);
    const draft = (await findDraft(cookie)) ?? undefined;
    if (!draft || draft !== request.nextUrl.searchParams.get("signup")) return loginError(request, "signup_invalid");
    if (!googleSignupAvailable()) return loginError(request, "signup_unavailable");
    signupId = draft;
  }

  // An account recovery link (scripts/operator-recover.mjs): checked now, and again when Google comes back.
  const recoverToken = request.nextUrl.searchParams.get("recover");
  let recoveryId: string | undefined;
  if (recoverToken !== null) {
    if (inviteId || wantsSignup) return loginError(request, "google_failed");
    const recovery = await findOpenRecovery(recoverToken);
    if (!recovery) return loginError(request, "recover_invalid");
    if (!mayUseGoogle(recovery.role)) return loginError(request, "recover_unavailable");
    recoveryId = recovery.id;
  }

  const flow = await createFlow(
    recoveryId
      ? { purpose: "recover", recoveryId, secret: config.flowSecret }
      : inviteId
      ? { purpose: "invite", inviteId, secret: config.flowSecret }
      : signupId
        ? { purpose: "signup", signupId, secret: config.flowSecret }
        : { purpose: "sign-in", secret: config.flowSecret },
  );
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
  if (!isSameOrigin(request)) return json({ success: false, error: "Request not allowed" }, 403);

  const user = await getSessionUser();
  if (!user) return json({ success: false, error: "User not authenticated" }, 401);

  const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
  const password = typeof body?.password === "string" ? body.password : "";

  const profile = await queryOne<{ role: string; status: string }>("SELECT role, status FROM user_profiles WHERE id = $1", [user.id]);
  if (!profile || profile.status !== "approved" || !mayUseGoogle(profile.role)) {
    return json({ success: false, error: "Google sign-in is not available for this account" }, 403);
  }
  if (await findIdentityForUser(user.id)) {
    return json({ success: false, error: "A Google account is already linked to this account" }, 409);
  }

  const check = await confirmPassword(user, password, request.headers);
  if (!check.ok) {
    if (check.reason === "throttled") {
      return NextResponse.json(
        { success: false, error: check.error, rateLimited: true },
        { status: 429, headers: { "Retry-After": String(check.retryAfter) } },
      );
    }
    return json({ success: false, error: check.error }, check.reason === "wrong" ? 401 : 400);
  }

  const flow = await createFlow({ purpose: "link", userId: user.id, secret: config.flowSecret });
  const response = json({
    success: true,
    url: buildAuthUrl({ clientId: config.clientId, redirectUri: googleRedirectUri(), state: flow.state, nonce: flow.nonce, verifier: flow.verifier }),
  });
  setFlowCookie(response, flow);
  return response;
}

// --- confirm with Google -------------------------------------------------------------------------------------

/**
 * Starts "confirm with Google" for the SIGNED-IN account: the account holder proves it is them again, without a
 * password, before a sensitive change (resetting a staff password, renaming a staff login). Only an account that already
 * linked Google can do it, and only the Google account it linked will do: the callback checks the `sub`.
 */
export async function startGoogleReauth(request: NextRequest): Promise<NextResponse> {
  const config = settings();
  if (!config) return json({ success: false, error: "Google sign-in is not available" }, 404);
  if (!isSameOrigin(request)) return json({ success: false, error: "Request not allowed" }, 403);

  const user = await getSessionUser();
  if (!user) return json({ success: false, error: "User not authenticated" }, 401);
  const profile = await queryOne<{ role: string; status: string }>("SELECT role, status FROM user_profiles WHERE id = $1", [user.id]);
  if (!profile || profile.status !== "approved" || !mayUseGoogle(profile.role)) {
    return json({ success: false, error: "Google sign-in is not available for this account" }, 403);
  }
  if (!(await findIdentityForUser(user.id))) return json({ success: false, error: "Link your Google account first" }, 409);

  const ip = clientIp(request.headers);
  if ((await retryAfterSeconds("google_start_ip", ip)) > 0) return json({ success: false, error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  await recordAttempt("google_start_ip", ip);

  const flow = await createFlow({ purpose: "reauth", userId: user.id, secret: config.flowSecret });
  const response = json({
    success: true,
    url: buildAuthUrl({ clientId: config.clientId, redirectUri: googleRedirectUri(), state: flow.state, nonce: flow.nonce, verifier: flow.verifier, prompt: "login", maxAge: 0 }),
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
  const finish = (response: NextResponse) => {
    // The sign-up draft's cookie is finished with too, whatever happened.
    response.cookies.set(DRAFT_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: cookieSecure(), path: DRAFT_COOKIE_PATH, maxAge: 0 });
    return state ? clearFlowCookie(response, state) : response;
  };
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
    // Someone already signed in who was only confirming it is them goes back to the page they were on, with a message,
    // not to the login page (they are signed in; nothing is wrong with their sign-in).
    if (flow.purpose === "reauth") return finish(await reauthFailed(request, flow.userId));
    return failed("google_failed");
  }

  if (flow.purpose === "link") return finish(await completeLink(request, flow.userId, claims));
  if (flow.purpose === "reauth") return finish(await completeReauth(request, flow.userId, claims));
  if (flow.purpose === "sign-in") return finish(await completeSignIn(request, claims));
  if (flow.purpose === "invite") return finish(await completeInvite(request, flow.inviteId, claims));
  if (flow.purpose === "signup") return finish(await completeSignup(request, flow.signupId, claims));
  if (flow.purpose === "recover") return finish(await completeRecover(request, flow.recoveryId, claims));
  return failed("google_not_invited"); // nothing else creates an account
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

  const result = await linkIdentity({ userId: user.id, subject: claims.sub, email: claims.email, audit: securityContext(request.headers, await subjectOf(user.id)) });
  if (result === "linked") return back("linked");
  return back(result === "subject_in_use" ? "in_use" : "already_linked");
}

/**
 * The invited person came back from Google. Everything that decides whether an account is made is in acceptInvite,
 * inside one transaction; here the session is started, and only for a freshly created, approved account.
 */
async function completeInvite(request: NextRequest, inviteId: string | null, claims: Claims): Promise<NextResponse> {
  if (!inviteId) return loginError(request, "invite_invalid");
  const result = await acceptInvite({ inviteId, subject: claims.sub, email: claims.email, hostedDomain: claims.hostedDomain, headers: request.headers });
  if (!result.ok) return loginError(request, result.code);

  const oldToken = (await cookies()).get(SESSION_COOKIE)?.value;
  if (oldToken) await query("DELETE FROM sessions WHERE token_hash = $1", [sha256Hex(oldToken)]);
  await createSession(result.userId);
  return NextResponse.redirect(appUrl(request, landingPath({ role: result.role, first_login: false })));
}

/**
 * Google came back for a sign-up draft. The account is made PENDING and nobody is signed in: the restaurant opens only
 * after an admin approves the request, and after that the owner signs in with Google as usual.
 */
async function completeSignup(request: NextRequest, signupId: string | null, claims: Claims): Promise<NextResponse> {
  if (!signupId) return loginError(request, "signup_invalid");
  const cookie = parseDraftCookie(request.cookies.get(DRAFT_COOKIE)?.value);
  const result = await confirmSignupWithGoogle({ signupId, cookie, subject: claims.sub, email: claims.email });
  if (!result.ok) return loginError(request, result.code);
  return NextResponse.redirect(appUrl(request, "/login?notice=signup_pending"));
}

/** Google came back for "confirm with Google": the same person, the same Google account, this session. */
async function completeReauth(request: NextRequest, flowUserId: string | null, claims: Claims): Promise<NextResponse> {
  const user = await getSessionUser();
  if (!user || !flowUserId || user.id !== flowUserId) return loginError(request, "google_session");
  const profile = await queryOne<{ role: string; status: string }>("SELECT role, status FROM user_profiles WHERE id = $1", [user.id]);
  const back = (result: string) => NextResponse.redirect(appUrl(request, `${returnPath(profile?.role ?? "")}?confirmed=${result}`));
  if (!profile || profile.status !== "approved" || !mayUseGoogle(profile.role) || !platformDomainAllows(profile.role, claims.hostedDomain)) {
    await recordReauth(request.headers, user.id, { method: "google", ok: false, reason: "not_allowed" });
    return back("not_allowed");
  }
  // Only the Google account this one linked counts: another Google account that is merely signed in proves nothing.
  const identity = await findIdentityForUser(user.id);
  if (!identity || identity.subject !== claims.sub) {
    await recordReauth(request.headers, user.id, { method: "google", ok: false, reason: "wrong_account" });
    return back("wrong_account");
  }
  const marked = await markSessionConfirmed(user.id);
  await recordReauth(request.headers, user.id, marked ? { method: "google", ok: true } : { method: "google", ok: false, reason: "failed" });
  return back(marked ? "ok" : "failed");
}

/** Google's answer could not be used (not recent enough, no auth_time, a bad token): back to the page, "could not confirm". */
async function reauthFailed(request: NextRequest, flowUserId: string | null): Promise<NextResponse> {
  const user = await getSessionUser();
  if (!user || !flowUserId || user.id !== flowUserId) return loginError(request, "google_session");
  const profile = await queryOne<{ role: string }>("SELECT role FROM user_profiles WHERE id = $1", [user.id]);
  await recordReauth(request.headers, user.id, { method: "google", ok: false, reason: "failed" });
  return NextResponse.redirect(appUrl(request, `${returnPath(profile?.role ?? "")}?confirmed=failed`));
}

/** Where "confirm with Google" returns to: the page that asked for it. */
const returnPath = (role: string): string => (role === "super-admin" || role === "platform-admin" ? accountPath(role) : "/owner-dashboard/employee");

/** The recovered person came back from Google: the new Google account replaces the old one, and they are signed in. */
async function completeRecover(request: NextRequest, recoveryId: string | null, claims: Claims): Promise<NextResponse> {
  if (!recoveryId) return loginError(request, "recover_invalid");
  const result = await completeRecovery({ recoveryId, subject: claims.sub, email: claims.email, hostedDomain: claims.hostedDomain });
  if (!result.ok) return loginError(request, result.code);
  const oldToken = (await cookies()).get(SESSION_COOKIE)?.value;
  if (oldToken) await query("DELETE FROM sessions WHERE token_hash = $1", [sha256Hex(oldToken)]);
  // The new Google account is linked either way; signing in waits until the restaurant's plan includes staff accounts.
  const planRefused = await staffRefusal(result.role, (await subjectOf(result.userId))?.businessId ?? null);
  if (planRefused) return loginError(request, planRefused);
  await createSession(result.userId);
  return NextResponse.redirect(appUrl(request, landingPath({ role: result.role, first_login: result.firstLogin })));
}

async function completeSignIn(request: NextRequest, claims: Claims): Promise<NextResponse> {
  const identity = await findIdentityBySubject(claims.sub);
  if (!identity) {
    // No account is created or matched by e-mail; the e-mail is kept only as a hash prefix, like any unknown identifier.
    recordLoginFailure(request.headers, { identifier: claims.email, subject: null, reason: "not_linked", method: "google" });
    return loginError(request, "google_not_linked");
  }
  const subject = await subjectOf(identity.userId);

  const profile = await queryOne<{ role: string; status: string; first_login: boolean; employer_business_id: string | null }>(
    "SELECT role, status, first_login, employer_business_id FROM user_profiles WHERE id = $1",
    [identity.userId],
  );
  if (!profile || profile.status !== "approved") {
    recordLoginFailure(request.headers, { identifier: claims.email, subject, reason: "not_approved", method: "google" });
    return loginError(request, "google_not_approved");
  }
  // A known identity still needs today's role and domain policy: an account whose role was changed or whose
  // access was switched off cannot sign in just because it linked Google once.
  if (!mayUseGoogle(profile.role) || !platformDomainAllows(profile.role, claims.hostedDomain)) {
    recordLoginFailure(request.headers, { identifier: claims.email, subject, reason: "not_allowed", method: "google" });
    return loginError(request, "google_not_allowed");
  }
  const planRefused = await staffRefusal(profile.role, profile.employer_business_id);
  if (planRefused) {
    recordLoginFailure(request.headers, { identifier: claims.email, subject, reason: planRefused, method: "google" });
    return loginError(request, planRefused);
  }

  // Replace any session this browser already has, instead of leaving it behind.
  const oldToken = (await cookies()).get(SESSION_COOKIE)?.value;
  if (oldToken) await query("DELETE FROM sessions WHERE token_hash = $1", [sha256Hex(oldToken)]);
  await createSession(identity.userId);
  await recordGoogleSignIn(identity.id);
  if (subject) recordLoginSuccess(request.headers, subject, "google");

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
