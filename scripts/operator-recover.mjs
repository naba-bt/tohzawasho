// Account recovery for an owner, restaurant admin, platform admin or the super admin who can no longer sign in (the
// Google account was lost, changed or compromised, and the password is off). Run by a person with access to the
// server, AFTER checking who is asking (see docs/google-signin-runbook.md, section 4, "Recovering an account").
//
//   node scripts/operator-recover.mjs --email owner@example.com --reason "lost phone" --verified-by "video call, saw licence"
//   node scripts/operator-recover.mjs --email owner@example.com --revoke        withdraw a link that was issued
//
// What it does, in one transaction: ends every session of the account, withdraws any earlier unused link, writes the
// request to the audit log (who verified what, and the operator), and prints a ONE-HOUR link. Opening the link and
// signing in with a Google account REPLACES the account's Google identity with that one (lib/auth/recovery.ts).
// The link is a bearer secret: send it only to the person you verified, never to the address on file alone.
// Needs DATABASE_URL (and NEXT_PUBLIC_APP_URL for the link). Staff accounts are not recovered here: the owner resets them.
import { createHash, randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import pg from "pg";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const next = process.argv[i + 1];
  return !next || next.startsWith("--") ? true : next;
};
const email = typeof arg("email") === "string" ? arg("email").trim().toLowerCase() : "";
const revoke = arg("revoke") === true;
const reason = typeof arg("reason") === "string" ? arg("reason").trim() : "";
const verifiedBy = typeof arg("verified-by") === "string" ? arg("verified-by").trim() : "";
const dbUrl = process.env.DATABASE_URL;
const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "");

if (!email || !dbUrl || (!revoke && (!reason || !verifiedBy || !appUrl))) {
  console.error('usage: node scripts/operator-recover.mjs --email <address> --reason "<why>" --verified-by "<how you checked who is asking>"');
  console.error("       node scripts/operator-recover.mjs --email <address> --revoke");
  console.error("needs DATABASE_URL and NEXT_PUBLIC_APP_URL in the environment");
  process.exit(2);
}

const ROLES = ["super-admin", "platform-admin", "restaurant-owner", "restaurant-admin"];
const operator = (() => {
  try {
    return userInfo().username;
  } catch {
    return "unknown";
  }
})();

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
try {
  await client.query("BEGIN");
  const found = await client.query(
    `SELECT u.id, p.role, p.status FROM users u JOIN user_profiles p ON p.id = u.id WHERE lower(u.email) = $1 FOR UPDATE OF u`,
    [email],
  );
  const account = found.rows[0];
  if (!account) throw new Error("no account with that address");
  if (!ROLES.includes(account.role)) throw new Error(`a ${account.role} account is not recovered here: the owner resets staff logins`);

  const withdrawn = await client.query(`UPDATE account_recoveries SET revoked_at = now() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL RETURNING id`, [account.id]);
  if (revoke) {
    await client.query(
      `INSERT INTO account_audit_log (actor_id, actor_role, action, target_id, target_label, to_role, detail) VALUES (NULL, 'operator', 'recovery', $1, $2, $3, $4)`,
      [account.id, email, account.role, JSON.stringify({ stage: "withdrawn", operator })],
    );
    await client.query("COMMIT");
    console.log(withdrawn.rowCount ? "The recovery link was withdrawn." : "There was no open recovery link for that account.");
  } else {
    if (account.status !== "approved") throw new Error(`the account is ${account.status}, not approved; recovery is for approved accounts`);
    const token = randomBytes(32).toString("base64url");
    const issued = await client.query(
      `INSERT INTO account_recoveries (user_id, token_hash, reason, verified_by, operator, expires_at) VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour') RETURNING id, expires_at`,
      [account.id, createHash("sha256").update(token).digest("hex"), reason, verifiedBy, operator],
    );
    const ended = await client.query("DELETE FROM sessions WHERE user_id = $1", [account.id]);
    await client.query(
      `INSERT INTO account_audit_log (actor_id, actor_role, action, target_id, target_label, to_role, detail) VALUES (NULL, 'operator', 'recovery', $1, $2, $3, $4)`,
      [account.id, email, account.role, JSON.stringify({ stage: "issued", recovery: issued.rows[0].id, reason, verified_by: verifiedBy, operator })],
    );
    await client.query("COMMIT");
    console.log(`Recovery link for ${email} (${account.role}), valid until ${new Date(issued.rows[0].expires_at).toISOString()}:`);
    console.log(`\n  ${appUrl}/recover?token=${token}\n`);
    console.log(`Sessions ended: ${ended.rowCount}. Earlier links withdrawn: ${withdrawn.rowCount}.`);
    console.log("Give it only to the person you verified. It works once; signing in with Google through it replaces the linked Google account.");
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(`Not done: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
