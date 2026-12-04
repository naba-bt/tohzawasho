// lib/db/pgrest.ts
// Small PostgREST/supabase-js style query builder over `pg`, plus the auth calls the app
// used (getUser, admin.createUser, ...). It lets existing call sites keep their shape while
// running on plain Postgres. Supported: select (plain columns, count, head), insert, update,
// upsert, delete, eq/neq/gt/gte/lt/lte/like/ilike/is/in/or, order, limit, range, single,
// maybeSingle. Embedded selects (`rel(cols)`) are NOT supported; write those with `query()`.
import {
  destroyAllSessions,
  destroyOtherSessions,
  destroySession,
  getSessionUser,
  hashPassword,
  authenticate,
} from "@/lib/auth/session";
import { pool } from "@/lib/db";
import { mayUsePassword, PASSWORD_OFF_MESSAGE } from "@/lib/auth/password-policy";
import { localStorageBucket } from "@/lib/storage/local";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

export interface PgError {
  message: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
}

export interface PgResult<D = any[]> {
  data: D | null;
  error: PgError | null;
  count: number | null;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Invalid identifier: ${name}`);
  return `"${name}"`;
}

// jsonb columns take objects/arrays; pg would turn arrays into Postgres arrays.
function toParam(v: unknown): unknown {
  return v !== null && typeof v === "object" && !(v instanceof Date)
    ? JSON.stringify(v)
    : v;
}

const OPERATORS: Record<string, string> = {
  eq: "=",
  neq: "<>",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  like: "LIKE",
  ilike: "ILIKE",
};

interface Relation {
  child: string;
  childCol: string;
  parent: string;
  parentCol: string;
}

// Single-column foreign keys in public, read once. Used to resolve embedded selects.
let relationsPromise: Promise<Relation[]> | null = null;
function loadRelations(): Promise<Relation[]> {
  relationsPromise ??= pool
    .query(
      `SELECT cl.relname AS child, a.attname AS "childCol",
              pl.relname AS parent, af.attname AS "parentCol"
         FROM pg_constraint c
         JOIN pg_class cl ON cl.oid = c.conrelid
         JOIN pg_class pl ON pl.oid = c.confrelid
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
         JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = c.confkey[1]
        WHERE c.contype = 'f' AND cardinality(c.conkey) = 1
          AND c.connamespace = 'public'::regnamespace`,
    )
    .then((r) => r.rows as Relation[]);
  return relationsPromise;
}

class QueryBuilder<D = any[]> implements PromiseLike<PgResult<D>> {
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private columns = "*";
  private returning = false;
  private countExact = false;
  private head = false;
  private rows: Row[] = [];
  private patch: Row = {};
  private conflict = "id";
  private ignoreDuplicates = false;
  private conds: string[] = [];
  private embedConds: Record<string, string[]> = {};
  private params: unknown[] = [];
  private orders: string[] = [];
  private limitN?: number;
  private offsetN?: number;
  private shape: "many" | "single" | "maybe" = "many";
  private failure: Error | null = null;

  constructor(private table: string) {}

  private guard(fn: () => void): this {
    try {
      fn();
    } catch (e) {
      this.failure ??= e as Error;
    }
    return this;
  }

  // `asArray` keeps a JS array as a Postgres array (for ANY(...)) instead of jsonb text.
  private param(value: unknown, asArray = false): string {
    this.params.push(asArray ? value : toParam(value));
    return `$${this.params.length}`;
  }

  // Filters like "payments.created_at" apply to an embedded relation, not the base table.
  private addCond(col: string, op: string, value: unknown): void {
    const dot = col.indexOf(".");
    if (dot === -1) {
      this.conds.push(this.compare(col, op, value));
      return;
    }
    const rel = col.slice(0, dot);
    const sql = `${ident(rel)}.${ident(col.slice(dot + 1))} ${OPERATORS[op]} ${this.param(value)}`;
    (this.embedConds[rel] ??= []).push(sql);
  }

  private compare(col: string, op: string, value: unknown): string {
    return `${ident(col)} ${OPERATORS[op]} ${this.param(value)}`;
  }

  select(columns = "*", opts?: { count?: "exact"; head?: boolean }): this {
    this.columns = columns;
    if (this.op !== "select") this.returning = true;
    if (opts?.count) this.countExact = true;
    if (opts?.head) this.head = true;
    return this;
  }

  insert(values: Row | Row[]): this {
    this.op = "insert";
    this.rows = Array.isArray(values) ? values : [values];
    return this;
  }

  upsert(
    values: Row | Row[],
    opts?: { onConflict?: string; ignoreDuplicates?: boolean },
  ): this {
    this.op = "upsert";
    this.rows = Array.isArray(values) ? values : [values];
    if (opts?.onConflict) this.conflict = opts.onConflict;
    this.ignoreDuplicates = !!opts?.ignoreDuplicates;
    return this;
  }

  update(patch: Row): this {
    this.op = "update";
    this.patch = patch;
    return this;
  }

  delete(): this {
    this.op = "delete";
    return this;
  }

  eq(col: string, value: unknown) {
    return this.guard(() => this.addCond(col, "eq", value));
  }
  neq(col: string, value: unknown) {
    return this.guard(() => this.addCond(col, "neq", value));
  }
  gt(col: string, value: unknown) {
    return this.guard(() => this.addCond(col, "gt", value));
  }
  gte(col: string, value: unknown) {
    return this.guard(() => this.addCond(col, "gte", value));
  }
  lt(col: string, value: unknown) {
    return this.guard(() => this.addCond(col, "lt", value));
  }
  lte(col: string, value: unknown) {
    return this.guard(() => this.addCond(col, "lte", value));
  }
  like(col: string, value: string) {
    return this.guard(() => this.addCond(col, "like", value));
  }
  ilike(col: string, value: string) {
    return this.guard(() => this.addCond(col, "ilike", value));
  }

  is(col: string, value: null | boolean) {
    return this.guard(() => {
      const literal = value === null ? "NULL" : value ? "TRUE" : "FALSE";
      this.conds.push(`${ident(col)} IS ${literal}`);
    });
  }

  /** jsonb containment (PostgREST "cs"): a JSON string or any value that serialises to JSON. */
  contains(col: string, value: unknown) {
    return this.guard(() => {
      const json = typeof value === "string" ? value : JSON.stringify(value);
      this.conds.push(`${ident(col)} @> ${this.param(json, true)}::jsonb`);
    });
  }

  in(col: string, values: unknown[]) {
    return this.guard(() => {
      this.conds.push(
        values.length === 0
          ? "FALSE"
          : `${ident(col)} = ANY(${this.param(values, true)})`,
      );
    });
  }

  /** PostgREST filter string, e.g. "journal_number.ilike.%x%,phone_number.ilike.%x%" */
  or(expression: string) {
    return this.guard(() => {
      const parts = expression.split(",").map((part) => {
        const [col, op, ...rest] = part.split(".");
        if (!OPERATORS[op]) throw new Error(`Unsupported or() operator: ${op}`);
        return this.compare(col, op, rest.join("."));
      });
      this.conds.push(`(${parts.join(" OR ")})`);
    });
  }

  order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
    return this.guard(() => {
      const dir = opts?.ascending === false ? "DESC" : "ASC";
      const nulls =
        opts?.nullsFirst === undefined
          ? ""
          : opts.nullsFirst
            ? " NULLS FIRST"
            : " NULLS LAST";
      this.orders.push(`${ident(col)} ${dir}${nulls}`);
    });
  }

  limit(n: number): this {
    this.limitN = n;
    return this;
  }

  range(from: number, to: number): this {
    this.offsetN = from;
    this.limitN = to - from + 1;
    return this;
  }

  single(): QueryBuilder<any> {
    this.shape = "single";
    if (this.op !== "select") this.returning = true;
    return this as unknown as QueryBuilder<any>;
  }

  maybeSingle(): QueryBuilder<any> {
    this.shape = "maybe";
    if (this.op !== "select") this.returning = true;
    return this as unknown as QueryBuilder<any>;
  }

  then<A = PgResult<D>, B = never>(
    onfulfilled?: ((value: PgResult<D>) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: any) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.execute().then(onfulfilled, onrejected);
  }

  // Splits "a, b, rel(x, y)" on top-level commas only.
  private splitTopLevel(text: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let current = "";
    for (const ch of text) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) {
        parts.push(current);
        current = "";
      } else {
        current += ch;
      }
    }
    parts.push(current);
    return parts.map((p) => p.trim()).filter(Boolean);
  }

  private plainColumns(list: string, qualifier?: string): string {
    const prefix = qualifier ? `${ident(qualifier)}.` : "";
    return this.splitTopLevel(list)
      .map((c) => {
        if (c === "*") return `${prefix}*`;
        if (!IDENT.test(c)) {
          throw new Error(`Unsupported select expression "${c}" on ${this.table}`);
        }
        return `${prefix}${ident(c)}`;
      })
      .join(", ");
  }

  /**
   * Select list for an embedded table. Handles relations nested inside it (e.g. categories ->
   * items -> sizes) by recursing; each level is a correlated jsonb subquery on its parent.
   */
  private async childList(table: string, cols: string, relations: Relation[]): Promise<string> {
    const out: string[] = [];
    for (const item of this.splitTopLevel(cols)) {
      const m = item.match(/^(?:(\w+):)?(\w+)(!inner)?\s*\(([\s\S]*)\)$/);
      if (!m) {
        out.push(this.plainColumns(item, table));
        continue;
      }
      const [, alias, rel, , sub] = m;
      const toOne = relations.find((r) => r.child === table && r.parent === rel);
      const toMany = relations.find((r) => r.child === rel && r.parent === table);
      if (toOne && toMany) throw new Error(`Ambiguous relationship ${table} <-> ${rel}; write a manual query`);
      if (!toOne && !toMany) throw new Error(`No relationship between ${table} and ${rel}`);
      const join = toOne
        ? `${ident(rel)}.${ident(toOne.parentCol)} = ${ident(table)}.${ident(toOne.childCol)}`
        : `${ident(rel)}.${ident(toMany!.childCol)} = ${ident(table)}.${ident(toMany!.parentCol)}`;
      const inside = `SELECT ${await this.childList(rel, sub, relations)} FROM ${ident(rel)} WHERE ${join}`;
      out.push(
        (toOne
          ? `(SELECT to_jsonb(_r) FROM (${inside}) _r)`
          : `COALESCE((SELECT jsonb_agg(to_jsonb(_r)) FROM (${inside}) _r), '[]'::jsonb)`) +
          ` AS ${ident(alias ?? rel)}`,
      );
    }
    return out.join(", ");
  }

  /** Builds the SELECT list; embedded relations become correlated jsonb subqueries. */
  private async selectList(): Promise<{ list: string; inner: string[] }> {
    const items = this.splitTopLevel(this.columns);
    const columns: string[] = [];
    const inner: string[] = [];
    const used = new Set<string>();
    let relations: Relation[] | null = null;

    for (const item of items) {
      const match = item.match(/^(?:(\w+):)?(\w+)(!inner)?\s*\(([\s\S]*)\)$/);
      if (!match) {
        columns.push(this.plainColumns(item, this.table));
        continue;
      }
      const [, alias, rel, isInner, childCols] = match;
      relations ??= await loadRelations();
      const toOne = relations.find((r) => r.child === this.table && r.parent === rel);
      const toMany = relations.find((r) => r.child === rel && r.parent === this.table);
      if (toOne && toMany) {
        throw new Error(`Ambiguous relationship ${this.table} <-> ${rel}; write a manual query`);
      }
      if (!toOne && !toMany) {
        throw new Error(`No relationship between ${this.table} and ${rel}`);
      }
      used.add(rel);

      const extra = (this.embedConds[rel] ?? []).map((c) => ` AND ${c}`).join("");
      const base = ident(this.table);
      const target = ident(rel);
      const join = toOne
        ? `${target}.${ident(toOne.parentCol)} = ${base}.${ident(toOne.childCol)}`
        : `${target}.${ident(toMany!.childCol)} = ${base}.${ident(toMany!.parentCol)}`;
      const inside = `SELECT ${await this.childList(rel, childCols, relations)} FROM ${target} WHERE ${join}${extra}`;
      columns.push(
        (toOne
          ? `(SELECT to_jsonb(_r) FROM (${inside}) _r)`
          : `COALESCE((SELECT jsonb_agg(to_jsonb(_r)) FROM (${inside}) _r), '[]'::jsonb)`) +
          ` AS ${ident(alias ?? rel)}`,
      );
      if (isInner) inner.push(`EXISTS (SELECT 1 FROM ${target} WHERE ${join}${extra})`);
    }

    for (const rel of Object.keys(this.embedConds)) {
      if (!used.has(rel)) throw new Error(`Filter on "${rel}" but it is not embedded in select()`);
    }
    return { list: columns.join(", "), inner };
  }

  private columnList(): string {
    return this.plainColumns(this.columns);
  }

  private where(extra: string[] = []): string {
    const all = [...this.conds, ...extra];
    return all.length ? ` WHERE ${all.join(" AND ")}` : "";
  }

  private async run(sql: string, params: unknown[]): Promise<Row[]> {
    const result = await pool.query(sql, params);
    return result.rows;
  }

  private async execute(): Promise<PgResult<D>> {
    try {
      if (this.failure) throw this.failure;
      const table = ident(this.table);
      // Mutations use plain RETURNING columns; embeds are select-only.
      const cols = this.op === "select" ? "" : this.columnList();
      let rows: Row[] | null = null;
      let count: number | null = null;

      if (this.op === "select") {
        const { list, inner } = await this.selectList();
        if (this.countExact) {
          const counted = await this.run(
            `SELECT count(*) AS n FROM ${table}${this.where(inner)}`,
            this.params,
          );
          count = counted[0].n;
        }
        if (!this.head) {
          let sql = `SELECT ${list} FROM ${table}${this.where(inner)}`;
          if (this.orders.length) sql += ` ORDER BY ${this.orders.join(", ")}`;
          if (this.limitN !== undefined) sql += ` LIMIT ${Number(this.limitN)}`;
          if (this.offsetN !== undefined) sql += ` OFFSET ${Number(this.offsetN)}`;
          rows = await this.run(sql, this.params);
        }
      } else {
        const returning = this.returning ? ` RETURNING ${cols}` : "";

        if (this.op === "insert" || this.op === "upsert") {
          const keys = [
            ...new Set(
              this.rows.flatMap((r) =>
                Object.keys(r).filter((k) => r[k] !== undefined),
              ),
            ),
          ];
          let sql: string;
          if (keys.length === 0) {
            sql = `INSERT INTO ${table} DEFAULT VALUES`;
          } else {
            const tuples = this.rows.map(
              (r) =>
                `(${keys
                  .map((k) => (r[k] === undefined ? "DEFAULT" : this.param(r[k])))
                  .join(", ")})`,
            );
            sql = `INSERT INTO ${table} (${keys.map(ident).join(", ")}) VALUES ${tuples.join(", ")}`;
          }
          if (this.op === "upsert") {
            const target = this.conflict.split(",").map((c) => ident(c.trim()));
            const updates = keys
              .filter((k) => !this.conflict.split(",").map((c) => c.trim()).includes(k))
              .map((k) => `${ident(k)} = EXCLUDED.${ident(k)}`);
            sql +=
              this.ignoreDuplicates || updates.length === 0
                ? ` ON CONFLICT (${target.join(", ")}) DO NOTHING`
                : ` ON CONFLICT (${target.join(", ")}) DO UPDATE SET ${updates.join(", ")}`;
          }
          rows = await this.run(sql + returning, this.params);
        } else {
          if (this.conds.length === 0) {
            throw new Error(`${this.op} on ${this.table} requires a filter`);
          }
          if (this.op === "update") {
            const keys = Object.keys(this.patch).filter(
              (k) => this.patch[k] !== undefined,
            );
            if (keys.length === 0) throw new Error("update() with no values");
            // Filters were numbered from $1; SET values go first, so shift the filters.
            const offset = keys.length;
            const sets = keys.map((k, i) => `${ident(k)} = $${i + 1}`);
            const where = this.conds
              .map((c) => c.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + offset}`))
              .join(" AND ");
            rows = await this.run(
              `UPDATE ${table} SET ${sets.join(", ")} WHERE ${where}${returning}`,
              [...keys.map((k) => toParam(this.patch[k])), ...this.params],
            );
          } else {
            rows = await this.run(
              `DELETE FROM ${table}${this.where()}${returning}`,
              this.params,
            );
          }
        }
      }

      return this.shapeResult(rows, count);
    } catch (e: any) {
      return {
        data: null,
        count: null,
        error: {
          message: e?.message ?? "Database error",
          code: e?.code,
          details: e?.detail ?? null,
          hint: e?.hint ?? null,
        },
      };
    }
  }

  private shapeResult(rows: Row[] | null, count: number | null): PgResult<D> {
    if (rows === null) return { data: null, error: null, count };
    if (this.shape === "many") return { data: rows as D, error: null, count };
    if (this.shape === "maybe" && rows.length === 0) {
      return { data: null, error: null, count };
    }
    if (rows.length === 1) return { data: rows[0] as D, error: null, count };
    return {
      data: null,
      count,
      error: {
        message: "JSON object requested, multiple (or no) rows returned",
        code: "PGRST116",
        details: `The result contains ${rows.length} rows`,
      },
    };
  }
}

/* ------------------------------ auth ------------------------------ */

interface AuthError {
  message: string;
  status: number;
}
const authError = (message: string, status = 400): AuthError => ({ message, status });

interface AccountUser {
  id: string;
  email: string;
}

async function updateAccount(
  id: string,
  attrs: { email?: string; password?: string },
): Promise<{ data: { user: AccountUser | null }; error: AuthError | null }> {
  try {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (attrs.email) {
      params.push(attrs.email.toLowerCase().trim());
      sets.push(`email = $${params.length}`);
    }
    if (attrs.password) {
      params.push(await hashPassword(attrs.password));
      sets.push(`password_hash = $${params.length}`);
    }
    if (sets.length === 0) return { data: { user: null }, error: authError("Nothing to update") };
    // No path sets a password for a role whose password sign-in is switched off (plan phase 4).
    if (attrs.password) {
      const owner = await pool.query("SELECT role FROM user_profiles WHERE id = $1", [id]);
      if (!mayUsePassword(owner.rows[0]?.role)) return { data: { user: null }, error: authError(PASSWORD_OFF_MESSAGE, 403) };
    }
    params.push(id);
    const result = await pool.query(
      `UPDATE users SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length} RETURNING id, email`,
      params,
    );
    if (result.rows.length === 0) {
      return { data: { user: null }, error: authError("User not found", 404) };
    }
    return { data: { user: result.rows[0] }, error: null };
  } catch (e: any) {
    const duplicate = e?.code === "23505";
    return {
      data: { user: null },
      error: authError(
        duplicate ? "A user with this email address has already been registered" : e?.message,
        duplicate ? 422 : 500,
      ),
    };
  }
}

const auth = {
  async getUser() {
    const user = await getSessionUser();
    return user
      ? { data: { user }, error: null }
      : { data: { user: null }, error: authError("Auth session missing!", 401) };
  },

  async getSession() {
    const user = await getSessionUser();
    return { data: { session: user ? { user } : null }, error: null };
  },

  async signOut(): Promise<{ error: AuthError | null }> {
    await destroySession();
    return { error: null };
  },

  /** Verifies credentials only; it does not create a session (login routes do that). */
  async signInWithPassword(credentials: { email: string; password: string }) {
    const user = await authenticate(credentials.email, credentials.password);
    return user
      ? { data: { user, session: null }, error: null }
      : {
          data: { user: null, session: null },
          error: authError("Invalid login credentials", 400),
        };
  },

  /** Updates the signed-in user's own email and/or password. */
  async updateUser(attrs: { email?: string; password?: string }) {
    const user = await getSessionUser();
    if (!user) return { data: { user: null }, error: authError("Auth session missing!", 401) };
    const result = await updateAccount(user.id, attrs);
    // A changed password signs out every other device; this one stays signed in.
    if (!result.error && attrs.password) await destroyOtherSessions(user.id);
    return result;
  },

  admin: {
    async createUser(attrs: { email: string; password: string; email_confirm?: boolean }) {
      try {
        const result = await pool.query(
          "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email",
          [attrs.email.toLowerCase().trim(), await hashPassword(attrs.password)],
        );
        return { data: { user: result.rows[0] as AccountUser }, error: null };
      } catch (e: any) {
        const duplicate = e?.code === "23505";
        return {
          data: { user: null },
          error: authError(
            duplicate
              ? "A user with this email address has already been registered"
              : e?.message,
            duplicate ? 422 : 500,
          ),
        };
      }
    },

    async getUserById(id: string) {
      const result = await pool.query("SELECT id, email FROM users WHERE id = $1", [id]);
      const user = (result.rows[0] as AccountUser | undefined) ?? null;
      return user
        ? { data: { user }, error: null }
        : { data: { user: null }, error: authError("User not found", 404) };
    },

    async listUsers(): Promise<{
      data: { users: AccountUser[] };
      error: AuthError | null;
    }> {
      const result = await pool.query("SELECT id, email FROM users");
      return { data: { users: result.rows as AccountUser[] }, error: null };
    },

    async updateUserById(id: string, attrs: { email?: string; password?: string }) {
      const result = await updateAccount(id, attrs);
      // A changed password ends the user's existing sessions
      if (!result.error && attrs.password) await destroyAllSessions(id);
      return result;
    },

    async deleteUser(id: string) {
      try {
        await pool.query("DELETE FROM users WHERE id = $1", [id]);
        return { data: { user: null }, error: null };
      } catch (e: any) {
        return { data: { user: null }, error: authError(e?.message, 500) };
      }
    },
  },
};

const storage = {
  from: (bucket: string) => localStorageBucket(bucket),
};

/** Calls a Postgres function with named arguments, like supabase.rpc(). */
async function rpc(fn: string, args: Row = {}): Promise<PgResult<any[]>> {
  try {
    if (!IDENT.test(fn)) throw new Error(`Invalid function name "${fn}"`);
    const keys = Object.keys(args);
    const named = keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(", ");
    const res = await pool.query(
      `SELECT * FROM public.${ident(fn)}(${named})`,
      keys.map((k) => toParam(args[k])),
    );
    return { data: res.rows, count: null, error: null };
  } catch (e: any) {
    return {
      data: null,
      count: null,
      error: {
        message: e?.message ?? "Database error",
        code: e?.code,
        details: e?.detail ?? null,
        hint: e?.hint ?? null,
      },
    };
  }
}

export function createDbClient() {
  return {
    from: (table: string) => new QueryBuilder(table),
    rpc,
    auth,
    storage,
  };
}
