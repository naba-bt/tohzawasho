// Local development database for manual testing. Runs Postgres in Docker (data survives restarts),
// applies db/local/*.sql the way deploy/app/migrate.sh does, seeds the dev users and writes .env.local.
//
//   node scripts/dev-local.mjs up                  start the database, create it, apply migrations, write .env.local
//   node scripts/dev-local.mjs seed                load the dev seed (WIPES every table; dev database only)
//   node scripts/dev-local.mjs migrate [--with-untracked]
//                                                  apply pending migrations; by default only the ones tracked in git, so an
//                                                  unmerged draft migration in your working folder is NOT applied
//   node scripts/dev-local.mjs reset [--with-untracked]
//                                                  drop and recreate the database, migrate and seed
//   node scripts/dev-local.mjs status              container, applied and pending migrations, seeded users
//   node scripts/dev-local.mjs down                stop the container (data kept)
//   node scripts/dev-local.mjs destroy             remove the container AND its data
//
// Then:  npm run dev   and open http://localhost:3000
//
// Everything here is for this machine only: the database listens on 127.0.0.1 with a fixed dev password.
// Needs Docker running. Nothing here touches any other database.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const CONTAINER = "tzs-dev-pg";
const VOLUME = "tzs-dev-pgdata";
const IMAGE = "postgres:17"; // the same image the test suite uses
const PORT = 54329;
const PASSWORD = "devpassword";
const DB = "tohzawasho_dev"; // the seed refuses to run unless the name looks like dev/test
const ROOT = process.cwd();
const MIGRATIONS = path.join(ROOT, "db", "local");

const [command = "help", ...flags] = process.argv.slice(2);
const withUntracked = flags.includes("--with-untracked");

const run = (cmd, args, options = {}) => spawnSync(cmd, args, { encoding: "utf8", ...options });
const docker = (...args) => run("docker", args);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function requireDocker() {
  if (docker("version", "--format", "{{.Server.Version}}").status !== 0) {
    fail("Docker is not running. Start Docker Desktop and try again.");
  }
}

function containerState() {
  const result = docker("inspect", "-f", "{{.State.Running}}", CONTAINER);
  if (result.status !== 0) return "missing";
  return result.stdout.trim() === "true" ? "running" : "stopped";
}

/** Runs psql inside the container. `input` is piped to stdin (use `-f /dev/stdin` to run it as a file). */
function psql(database, args, input) {
  return run(
    "docker",
    ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", database, "-v", "ON_ERROR_STOP=1", "-q", ...args],
    input === undefined ? {} : { input },
  );
}

const scalar = (database, sql) => psql(database, ["-At", "-c", sql]).stdout.trim();

async function waitUntilReady() {
  for (let i = 0; i < 60; i++) {
    const ready =
      docker("exec", CONTAINER, "pg_isready", "-U", "postgres", "-h", "127.0.0.1").status === 0 &&
      psql("postgres", ["-At", "-c", "select 1"]).status === 0;
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  fail("The database did not become ready in time.");
}

function startContainer() {
  requireDocker();
  const state = containerState();
  if (state === "running") return;
  if (state === "stopped") {
    const started = docker("start", CONTAINER);
    if (started.status !== 0) fail(started.stderr);
    return;
  }
  const created = docker(
    "run", "-d", "--name", CONTAINER,
    "-e", `POSTGRES_PASSWORD=${PASSWORD}`,
    "-v", `${VOLUME}:/var/lib/postgresql/data`,
    "-p", `127.0.0.1:${PORT}:5432`,
    IMAGE,
  );
  if (created.status !== 0) fail(created.stderr || "could not start the database container");
}

function ensureDatabase() {
  const exists = scalar("postgres", `SELECT 1 FROM pg_database WHERE datname = '${DB}'`);
  if (!exists) {
    const created = psql("postgres", ["-c", `CREATE DATABASE ${DB}`]);
    if (created.status !== 0) fail(created.stderr);
    console.log(`created database ${DB}`);
  }
}

/** The migration files to consider, in name order, never the seed. Tracked in git unless --with-untracked. */
function migrationFiles() {
  let names;
  if (withUntracked) {
    names = run("ls", [MIGRATIONS]).stdout.split("\n");
  } else {
    const tracked = run("git", ["ls-files", "db/local"], { cwd: ROOT });
    if (tracked.status !== 0) fail("git ls-files failed; run this from the repository root, or pass --with-untracked.");
    names = tracked.stdout.split("\n").map((line) => path.basename(line));
  }
  return names.filter((name) => name.endsWith(".sql") && name !== "002_seed.sql").sort();
}

function migrate() {
  psql(DB, ["-c", "CREATE TABLE IF NOT EXISTS public.schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"]);
  const files = migrationFiles();
  let applied = 0;
  for (const name of files) {
    if (scalar(DB, `SELECT 1 FROM public.schema_migrations WHERE filename = '${name}'`)) continue;
    console.log(`applying ${name}`);
    const result = psql(
      DB,
      ["--single-transaction", "-f", "/dev/stdin", "-c", `INSERT INTO public.schema_migrations (filename) VALUES ('${name}')`],
      readFileSync(path.join(MIGRATIONS, name), "utf8"),
    );
    if (result.status !== 0) fail(`${name} failed:\n${result.stderr}`);
    applied += 1;
  }
  console.log(applied ? `applied ${applied} migration(s)` : "migrations up to date");
  if (!withUntracked) {
    const skipped = run("git", ["ls-files", "--others", "--exclude-standard", "db/local"], { cwd: ROOT }).stdout
      .split("\n").filter((line) => line.endsWith(".sql")).map((line) => path.basename(line));
    if (skipped.length) console.log(`not applied (untracked drafts): ${skipped.join(", ")}. Use --with-untracked to include them.`);
  }
}

function seed() {
  const result = psql(DB, ["-f", "/dev/stdin"], readFileSync(path.join(MIGRATIONS, "002_seed.sql"), "utf8"));
  if (result.status !== 0) fail(`seed failed:\n${result.stderr}`);
  console.log("seeded. Dev logins (password Password123!):");
  console.log("  super admin   admin@tohzawasho.test");
  console.log("  platform admin padmin@tohzawasho.test  (sub admin of the platform; cannot suspend restaurants)");
  console.log("  owner         owner@tohzawasho.test");
  console.log("  rest. admin   radmin@tohzawasho.test   (sub admin of Druk Cafe; only the pages already converted show up)");
  console.log("  waiter        waiter1   (username)");
  console.log("  kitchen       kitchen1  (username)");
  console.log("  pending owner pending@tohzawasho.test (cannot sign in until approved)");
}

// Google sign-in: switched on locally, but it only appears on the login page once a client id and secret from
// Google Cloud are filled in (redirect URI: http://localhost:3000/api/auth/google/callback).
const googleBlock = () =>
  [
    "# Google sign-in. Fill in the client id and secret from Google Cloud Console (OAuth client, type Web application,",
    "# authorised redirect URI http://localhost:3000/api/auth/google/callback), then restart npm run dev.",
    "GOOGLE_LOGIN_ENABLED=true",
    "GOOGLE_LOGIN_ROLES=super-admin,restaurant-owner",
    "GOOGLE_CLIENT_ID=",
    "GOOGLE_CLIENT_SECRET=",
    `OAUTH_FLOW_SECRET=${randomBytes(32).toString("hex")}`,
    "",
  ].join("\n");

function writeEnv() {
  const file = path.join(ROOT, ".env.local");
  const url = `postgres://postgres:${PASSWORD}@127.0.0.1:${PORT}/${DB}`;
  if (existsSync(file)) {
    const current = readFileSync(file, "utf8");
    if (!current.includes(url)) {
      console.log(`.env.local already exists and does not point at this database. Not changed.\n  Expected: DATABASE_URL=${url}`);
    } else {
      console.log(".env.local already points at the local database");
      if (!current.includes("OAUTH_FLOW_SECRET=")) {
        appendFileSync(file, `\n${googleBlock()}`);
        console.log("added the Google sign-in block to .env.local (fill in GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)");
      }
    }
    return;
  }
  writeFileSync(
    file,
    [
      "# Written by scripts/dev-local.mjs. Local only; ignored by git.",
      `DATABASE_URL=${url}`,
      "NEXT_PUBLIC_APP_URL=http://localhost:3000",
      "STORAGE_DIR=./storage-data",
      "CRON_SECRET=dev-cron-secret",
      "# Optional switches for features that are off by default:",
      "# BAR_ROLE_ENABLED=true",
      "# ADMIN_ROLES_ENABLED=true",
      "# DELEGATED_PERMISSIONS_ENABLED=true",
      "",
      googleBlock(),
    ].join("\n"),
  );
  console.log("wrote .env.local");
}

function status() {
  const state = containerState();
  console.log(`container ${CONTAINER}: ${state} (127.0.0.1:${PORT})`);
  if (state !== "running") return;
  if (!scalar("postgres", `SELECT 1 FROM pg_database WHERE datname = '${DB}'`)) {
    console.log(`database ${DB}: missing (run "up")`);
    return;
  }
  const applied = scalar(DB, "SELECT count(*) FROM public.schema_migrations");
  const appliedNames = new Set(scalar(DB, "SELECT filename FROM public.schema_migrations").split("\n"));
  const pending = migrationFiles().filter((name) => !appliedNames.has(name));
  console.log(`migrations applied: ${applied}; pending: ${pending.length ? pending.join(", ") : "none"}`);
  const users = scalar(DB, "SELECT string_agg(coalesce(username, role) || ':' || role, ', ' ORDER BY role) FROM public.user_profiles");
  console.log(`users: ${users || "none (run \"seed\")"}`);
}

switch (command) {
  case "up":
    startContainer();
    await waitUntilReady();
    ensureDatabase();
    migrate();
    writeEnv();
    console.log('ready. Next: "node scripts/dev-local.mjs seed" (first time), then "npm run dev".');
    break;
  case "migrate":
    startContainer();
    await waitUntilReady();
    ensureDatabase();
    migrate();
    break;
  case "seed":
    startContainer();
    await waitUntilReady();
    ensureDatabase();
    seed();
    break;
  case "reset":
    startContainer();
    await waitUntilReady();
    psql("postgres", ["-c", `DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`]);
    ensureDatabase();
    migrate();
    seed();
    writeEnv();
    break;
  case "status":
    status();
    break;
  case "down":
    requireDocker();
    docker("stop", CONTAINER);
    console.log("stopped (data kept)");
    break;
  case "destroy":
    requireDocker();
    docker("rm", "-f", CONTAINER);
    docker("volume", "rm", VOLUME);
    console.log("removed the container and its data");
    break;
  default:
    console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
}
