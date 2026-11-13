// Copy every file the database points at out of Supabase Storage into local storage, then rewrite
// the stored URLs to the relative form the app serves. Run AFTER import.mjs.
//   node scripts/migrate/copy-storage.mjs --db <url> [--storage-dir ./storage-data] [--dry-run]
// Files are found from the URL columns, not by listing buckets, so no Supabase key is needed (the
// buckets are public). A URL is only rewritten once its file is on disk; failures are listed.
import { mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1]?.startsWith("--") || process.argv[i + 1] === undefined ? true : process.argv[i + 1]);
};
const dbUrl = arg("db") || process.env.DATABASE_URL;
const root = path.resolve(arg("storage-dir") || process.env.STORAGE_DIR || "./storage-data");
const dryRun = Boolean(arg("dry-run"));
if (!dbUrl) { console.error("usage: node scripts/migrate/copy-storage.mjs --db <url> [--storage-dir dir] [--dry-run]"); process.exit(2); }

const COLUMNS = [
  ["business_information", "logo_url"], ["business_information", "cover_photo_url"],
  ["menu_items", "image_url"], ["signup_requests", "business_license_url"],
  ["user_profiles", "business_license_url"],
];
const STORAGE_URL = /^(?:https?:\/\/[^/]+)?\/storage\/v1\/object\/public\/([A-Za-z0-9][A-Za-z0-9_-]{0,62})\/([^?#]+)/;

// Same path rules as lib/storage/local.ts: nothing may resolve outside the storage root
function target(bucket, rawPath) {
  const segments = decodeURIComponent(rawPath).split("/").filter(Boolean);
  if (!segments.length || segments.some((s) => s === "." || s === ".." || s.includes("\\") || s.includes("\0"))) return null;
  const full = path.join(root, bucket, ...segments);
  return full.startsWith(root + path.sep) ? full : null;
}
const exists = (p) => access(p).then(() => true, () => false);

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

// url -> { bucket, rawPath, uses: [[table, column]] }
const urls = new Map();
const external = new Set();
for (const [table, column] of COLUMNS) {
  const rows = (await client.query(`select distinct ${column} as u from public.${table} where ${column} is not null and ${column} <> ''`)).rows;
  for (const { u } of rows) {
    const m = STORAGE_URL.exec(u);
    if (!m) { external.add(`${table}.${column}: ${u}`); continue; }
    const e = urls.get(u) ?? { bucket: m[1], rawPath: m[2], uses: [] };
    e.uses.push([table, column]);
    urls.set(u, e);
  }
}

const absolute = [...urls].filter(([u]) => /^https?:/.test(u));
console.log(`${urls.size} storage URLs (${absolute.length} still absolute), ${external.size} non-storage URLs left alone`);
for (const x of external) console.log(`  external: ${x}`);
if (dryRun) {
  const perBucket = {};
  for (const [, e] of urls) perBucket[e.bucket] = (perBucket[e.bucket] ?? 0) + 1;
  console.log("per bucket:", perBucket, "\n--dry-run: nothing downloaded or changed");
  await client.end();
  process.exit(0);
}

let downloaded = 0, present = 0;
const failures = [];
for (const [url, { bucket, rawPath, uses }] of urls) {
  const file = target(bucket, rawPath);
  if (!file) { failures.push(`${url}: unsafe path`); continue; }

  if (await exists(file)) {
    present++;
  } else if (/^https?:/.test(url)) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, Buffer.from(await res.arrayBuffer()), { flag: "wx" });
      downloaded++;
    } catch (e) {
      failures.push(`${url}: ${e.message}`);
      continue;
    }
  } else {
    failures.push(`${url}: relative URL but no local file`);
    continue;
  }

  // File is on disk: strip the host so the URL survives any domain change
  const relative = url.replace(/^https?:\/\/[^/]+/, "");
  if (relative !== url) {
    for (const [table, column] of uses) {
      await client.query(`update public.${table} set ${column} = $1 where ${column} = $2`, [relative, url]);
    }
  }
}

console.log(`downloaded ${downloaded}, already present ${present}, failed ${failures.length}`);
if (failures.length) console.error("FAILED (URLs left unchanged):\n - " + failures.join("\n - "));
await client.end();
process.exit(failures.length ? 1 : 0);
