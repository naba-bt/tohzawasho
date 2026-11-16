// Load a Supabase export (see export-supabase.sql) into the local Postgres schema, then verify it.
//   node scripts/migrate/import.mjs --file migration-data/export.json --db postgres://... --wipe
// Wipes every data table in the target first, so it refuses databases whose name does not look
// like a rehearsal/dev/test database unless --allow-any-db is given.
import { readFileSync } from "node:fs";
import pg from "pg";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1]?.startsWith("--") ? true : process.argv[i + 1] ?? true);
};
const file = arg("file");
const dbUrl = arg("db") || process.env.DATABASE_URL;
if (!file || !dbUrl || !arg("wipe")) {
  console.error("usage: node scripts/migrate/import.mjs --file <export.json> --db <url> --wipe [--allow-any-db] [--dedupe-hours]");
  process.exit(2);
}

// Parents before children. user_profiles and business_information reference each other
// (employer_business_id), so that one column is filled in after both are loaded.
const LOAD_ORDER = [
  "users", "user_profiles", "business_information", "business_hours", "menu_categories",
  "menu_items", "menu_item_sizes", "menu_setup_status", "restaurant_tables", "orders",
  "payments", "signup_requests", "password_reset_tokens",
];
const WIPE = [...LOAD_ORDER, "sessions"];
const DEFERRED = { user_profiles: ["employer_business_id"] };

function readPayload(path) {
  let text = readFileSync(path, "utf8").trim();
  if (text.startsWith("payload")) {
    // CSV download from the SQL editor: header line, then one quoted cell
    text = text.slice(text.indexOf("\n") + 1).trim();
    if (text.startsWith('"')) text = text.slice(1, text.lastIndexOf('"')).replace(/""/g, '"');
  }
  const parsed = JSON.parse(text);
  // "Copy as JSON" from the SQL editor wraps the single row: [{"payload": {...}}]
  if (Array.isArray(parsed)) return parsed[0]?.payload ?? parsed[0];
  return parsed.payload && !parsed.users ? parsed.payload : parsed;
}

const payload = readPayload(file);
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const dbName = (await client.query("select current_database() as d")).rows[0].d;
if (!/rehears|dev|test|scratch/i.test(dbName) && !arg("allow-any-db")) {
  console.error(`Refusing to wipe database "${dbName}": name must contain rehearsal/dev/test/scratch (or pass --allow-any-db).`);
  process.exit(2);
}
console.log(`Target database: ${dbName}`);

// Local columns per table
const localCols = {};
for (const r of (await client.query(
  `select table_name, column_name, is_nullable, column_default from information_schema.columns where table_schema='public'`)).rows) {
  (localCols[r.table_name] ??= {})[r.column_name] = r;
}

// 1. Schema drift report
const liveCols = {};
for (const c of payload.columns ?? []) (liveCols[c.table] ??= new Set()).add(c.column);
let warnings = 0;
for (const t of LOAD_ORDER.filter((t) => t !== "users")) {
  for (const c of liveCols[t] ?? []) {
    if (!localCols[t]?.[c]) { console.warn(`WARN  live column ${t}.${c} does not exist locally; its data is dropped`); warnings++; }
  }
  for (const [c, info] of Object.entries(localCols[t] ?? {})) {
    if (liveCols[t] && !liveCols[t].has(c) && info.is_nullable === "NO" && !info.column_default) {
      console.warn(`WARN  local NOT NULL column ${t}.${c} has no default and is missing in live`); warnings++;
    }
  }
}

// 2. Data sanity before touching the database
const badUsers = (payload.users ?? []).filter((u) => !u.email || !u.password_hash);
if (badUsers.length) {
  console.error(`ABORT ${badUsers.length} auth user(s) without email or password hash (e.g. OAuth/phone-only): ${badUsers.map((u) => u.id).join(", ")}`);
  process.exit(1);
}

async function load(table, omit = []) {
  const rows = payload[table] ?? [];
  if (rows.length === 0) return 0;
  const keys = new Set(rows.flatMap((r) => Object.keys(r)));
  const cols = Object.keys(localCols[table]).filter((c) => keys.has(c) && !omit.includes(c));
  const list = cols.map((c) => `"${c}"`).join(", ");
  const res = await client.query(
    `insert into public.${table} (${list}) select ${list} from json_populate_recordset(null::public.${table}, $1::json)`,
    [JSON.stringify(rows)],
  );
  return res.rowCount;
}

// 3. Wipe and load, all or nothing
let failed = false;
const loaded = {};
try {
  await client.query("BEGIN");
  await client.query(`TRUNCATE ${WIPE.map((t) => `public.${t}`).join(", ")} CASCADE`);
  for (const t of LOAD_ORDER) loaded[t] = await load(t, DEFERRED[t] ?? []);

  // Link staff to their employer's business now that both tables exist
  const staff = (payload.user_profiles ?? []).filter((p) => p.employer_business_id);
  if (staff.length) {
    await client.query(
      `update public.user_profiles p set employer_business_id = s.employer_business_id
         from json_to_recordset($1::json) as s(id uuid, employer_business_id uuid) where p.id = s.id`,
      [JSON.stringify(staff.map((p) => ({ id: p.id, employer_business_id: p.employer_business_id })))],
    );
  }

  // 4. Verify against the counts taken at export time
  const problems = [];
  console.log("\ntable                    exported  in-file  loaded");
  for (const t of LOAD_ORDER) {
    const exported = Number(payload.counts?.[t] ?? -1);
    const inFile = (payload[t] ?? []).length;
    const inDb = Number((await client.query(`select count(*) c from public.${t}`)).rows[0].c);
    const ok = exported === inFile && inFile === inDb;
    console.log(`${t.padEnd(24)} ${String(exported).padStart(8)} ${String(inFile).padStart(8)} ${String(inDb).padStart(7)} ${ok ? "" : "  <-- MISMATCH"}`);
    if (!ok) problems.push(`${t}: exported ${exported}, file ${inFile}, loaded ${inDb}`);
  }

  const q = async (sql) => (await client.query(sql)).rows[0];

  // Order lines: the export carries them as a JSON array on each order. Convert them into rows
  // (migration 013) and check, order by order, that nothing was lost or changed. A line count or a
  // sum of unit price x quantity that differs is a problem and stops the import. A stored subtotal
  // that never matched its own lines is old data: it is listed here and left as it was.
  if (localCols.order_items) {
    const converted = (await client.query("select * from public.backfill_order_items()")).rows[0];
    const checked = (await client.query("select * from public.verify_order_items()")).rows;
    const errors = checked.filter((r) => r.kind === "error");
    const oldGaps = checked.filter((r) => r.kind === "warning");
    console.log(`
order lines: converted ${converted.orders_converted} order(s) into ${converted.lines_created} line row(s)`);
    for (const r of oldGaps.slice(0, 10)) console.warn(`WARN  order ${r.order_id}: ${r.problem} (stored ${r.expected}, lines ${r.found})`);
    if (oldGaps.length > 10) console.warn(`WARN  ... and ${oldGaps.length - 10} more`);
    for (const r of errors.slice(0, 10)) problems.push(`order ${r.order_id}: ${r.problem} (expected ${r.expected}, found ${r.found})`);
    if (errors.length > 10) problems.push(`... and ${errors.length - 10} more orders that did not convert equally`);
  }
  const hashes = await q(`select count(*) filter (where password_hash ~ '^\\$2[aby]\\$') as bcrypt, count(*) as total from public.users`);
  if (hashes.bcrypt !== hashes.total) problems.push(`${hashes.total - hashes.bcrypt} user(s) have a non-bcrypt hash and cannot log in`);
  const tokens = await q(`select count(*) filter (where public_token is null or public_token = '') as missing, count(*) as total, count(distinct public_token) as distinct_tokens from public.restaurant_tables`);
  if (tokens.missing > 0 || tokens.distinct_tokens !== tokens.total) problems.push("restaurant_tables public_token missing or duplicated");
  const noProfile = await q(`select count(*) c from public.users u left join public.user_profiles p on p.id = u.id where p.id is null`);
  if (noProfile.c > 0) problems.push(`${noProfile.c} user(s) have no profile (cannot sign in)`);
  const ownerNoBiz = await q(`select count(*) c from public.user_profiles p where p.role='restaurant-owner' and p.status='approved' and p.first_login = false and not exists (select 1 from public.business_information b where b.user_id = p.id)`);
  if (ownerNoBiz.c > 0) problems.push(`${ownerNoBiz.c} approved owner(s) finished setup but have no business`);
  const badEmail = await q(`select count(*) c from public.users where email <> lower(email)`);
  if (badEmail.c > 0) console.warn(`WARN  ${badEmail.c} email(s) contain upper-case letters; login lowercases input, check how it matches`);

  // Live RLS has no DELETE policy on business_hours, so every profile edit there stacked a new set of
  // rows on top of the old ones. Report them; --dedupe-hours keeps the newest row per business and day.
  const dupHours = await q(`select coalesce(sum(n - 1), 0)::int as extra from (select count(*) n from public.business_hours group by business_id, day_of_week having count(*) > 1) d`);
  if (dupHours.extra > 0) {
    if (arg("dedupe-hours")) {
      await client.query(`delete from public.business_hours b using (
          select id, row_number() over (partition by business_id, day_of_week order by created_at desc, id) rn from public.business_hours) r
        where b.id = r.id and r.rn > 1`);
      console.log(`\nNOTE  removed ${dupHours.extra} duplicate business_hours row(s), kept the newest per business and day`);
    } else {
      console.warn(`\nWARN  ${dupHours.extra} duplicate business_hours row(s) (same business and day); re-run with --dedupe-hours to keep only the newest`);
    }
  }

  console.log(`\nbcrypt hashes: ${hashes.bcrypt}/${hashes.total}   table tokens: ${tokens.total} (distinct ${tokens.distinct_tokens})   schema warnings: ${warnings}`);
  if (problems.length) {
    failed = true;
    console.error("\nPROBLEMS:\n - " + problems.join("\n - "));
    await client.query("ROLLBACK");
    console.error("\nRolled back; the target database was not changed.");
  } else {
    await client.query("COMMIT");
    console.log("\nImport verified and committed. Everyone must log in again (sessions are not copied).");
  }
} catch (e) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("\nImport failed and was rolled back:", e.message);
  failed = true;
} finally {
  await client.end();
}
process.exit(failed ? 1 : 0);
