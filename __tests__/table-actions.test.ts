import { beforeEach, describe, expect, it, vi } from "vitest";

// Archiving ("deleting") a table and replacing its QR must stay inside the caller's
// business, refuse to hide an unpaid order, and drop the cached token page. The Supabase
// client is a small in-memory fake that applies .eq()/.is() filters like the real one.

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  businessId: null as string | null,
  tables: {} as Record<string, Row[]>,
  revalidatedTags: [] as string[],
  revalidatedPaths: [] as string[],
  audits: [] as string[],
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn((path: string) => state.revalidatedPaths.push(path)),
  revalidateTag: vi.fn((tag: string) => state.revalidatedTags.push(tag)),
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("@/lib/auth/business", () => ({
  getOwnedBusinessId: vi.fn(async () => state.businessId),
  getCurrentUserBusinessId: vi.fn(async () => state.businessId),
  // createOrder checks the caller's role (owner or waiter) through this.
  getCurrentUserContext: vi.fn(async () =>
    state.businessId
      ? { userId: "cccccccc-0000-4000-8000-00000000000c", role: "restaurant-owner", businessId: state.businessId }
      : null,
  ),
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn() }));
vi.mock("@/lib/supabase/server", () => {
  const makeClient = () => ({
    from(table: string) {
      const filters: [string, unknown][] = [];
      let patch: Row | null = null;
      const matching = () =>
        (state.tables[table] ?? []).filter((row) =>
          filters.every(([col, val]) =>
            val === null ? row[col] == null : row[col] === val,
          ),
        );
      const run = async () => {
        const rows = matching();
        if (patch) rows.forEach((row) => Object.assign(row, patch));
        // Return a copy, like a real response, so later updates don't rewrite it.
        return { data: rows[0] ? { ...rows[0] } : null, error: null };
      };
      const query = {
        select: () => query,
        update: (values: Row) => {
          patch = values;
          return query;
        },
        eq: (column: string, value: unknown) => {
          filters.push([column, value]);
          return query;
        },
        is: (column: string, value: unknown) => {
          filters.push([column, value]);
          return query;
        },
        limit: () => query,
        maybeSingle: run,
        single: run,
      };
      return query;
    },
  });
  return {
    createSupabaseServerClient: async () => makeClient(),
    supabaseAdmin: makeClient(),
  };
});

// replaceTableQR now runs in one transaction with its audit record (docs/plans/audit-logging.md). The transaction is a small
// fake that answers the three statements it issues; the real one is exercised in audit-writers-db.test.ts.
vi.mock("@/lib/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/db")>();
  const client = {
    async query(sql: string, params: unknown[] = []) {
      const rows = state.tables.restaurant_tables ?? [];
      if (/^\s*SELECT public_token/.test(sql)) {
        const row = rows.find((r) => r.id === params[0] && r.business_id === params[1]);
        return { rows: row ? [{ public_token: row.public_token, table_number: "1" }] : [], rowCount: row ? 1 : 0 };
      }
      if (/^\s*UPDATE public\.restaurant_tables/.test(sql)) {
        const row = rows.find((r) => r.id === params[0] && r.business_id === params[1]);
        if (row) Object.assign(row, { public_token: params[2], legacy_redirect: false });
        return { rows: [], rowCount: row ? 1 : 0 };
      }
      if (/INSERT INTO public\.audit_log/.test(sql)) {
        state.audits.push(String(params[3]));
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`unexpected statement: ${sql.slice(0, 40)}`);
    },
  };
  return { ...real, withTransaction: async (fn: (c: typeof client) => Promise<unknown>) => fn(client) };
});

// The order service talks to Postgres; these tests must never reach a database, so its writes are
// stubbed. (Its behaviour is tested in order-lines.test.ts and order-lines-db.test.ts.)
vi.mock("@/lib/orders/service", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/orders/service")>();
  return {
    ...real,
    readOrderLines: vi.fn(async () => []),
    lookupStaffReplay: vi.fn(async () => ({ state: "none" })),
    placeStaffOrder: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
    editStaffOrder: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
    setLineStatus: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
  };
});

import { createOrder } from "@/lib/actions/order/actions";
import {
  deleteTable,
  getTableTokenByIds,
  replaceTableQR,
} from "@/lib/actions/table/actions";

const BUSINESS_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const BUSINESS_B = "bbbbbbbb-0000-4000-8000-00000000000b";

beforeEach(() => {
  state.businessId = BUSINESS_A;
  state.revalidatedTags = [];
  state.revalidatedPaths = [];
  state.audits = [];
  state.tables = {
    restaurant_tables: [
      {
        id: "t1",
        business_id: BUSINESS_A,
        public_token: "tok-t1",
        is_active: true,
        archived_at: null,
        legacy_redirect: true,
      },
      {
        id: "t2",
        business_id: BUSINESS_B,
        public_token: "tok-t2",
        is_active: true,
        archived_at: null,
        legacy_redirect: true,
      },
    ],
    orders: [],
  };
});

const table = (id: string) =>
  state.tables.restaurant_tables.find((row) => row.id === id)!;

describe("deleteTable", () => {
  it("archives a table with no open order and drops its cached token page", async () => {
    const result = await deleteTable("t1");

    expect(result.success).toBe(true);
    expect(table("t1").is_active).toBe(false);
    expect(table("t1").archived_at).toBeTruthy();
    expect(state.revalidatedTags).toContain("table-token-tok-t1");
    expect(state.revalidatedPaths).toContain("/t/tok-t1");
  });

  it("refuses to archive a table that has a pending order", async () => {
    state.tables.orders = [
      {
        id: "o1",
        table_id: "t1",
        business_id: BUSINESS_A,
        payment_status: "pending",
      },
    ];

    const result = await deleteTable("t1");

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/open order/i);
    expect(table("t1").is_active).toBe(true);
    expect(table("t1").archived_at).toBeNull();
  });

  it("allows archiving when the table's orders are all paid", async () => {
    state.tables.orders = [
      {
        id: "o1",
        table_id: "t1",
        business_id: BUSINESS_A,
        payment_status: "completed",
      },
    ];

    expect((await deleteTable("t1")).success).toBe(true);
  });

  it("does not archive another business's table", async () => {
    const result = await deleteTable("t2");

    expect(result.success).toBe(false);
    expect(table("t2").is_active).toBe(true);
    expect(table("t2").archived_at).toBeNull();
  });
});

describe("replaceTableQR", () => {
  it("issues a new token, switches off the legacy URL and drops both cached pages", async () => {
    const result = await replaceTableQR("t1");

    expect(result.success).toBe(true);
    expect(table("t1").public_token).not.toBe("tok-t1");
    expect(table("t1").legacy_redirect).toBe(false);
    expect(state.revalidatedTags).toContain("table-token-tok-t1");
    expect(state.revalidatedTags).toContain(
      `table-token-${table("t1").public_token}`,
    );
    expect(state.revalidatedPaths).toContain("/t/tok-t1");
    expect(state.revalidatedPaths).toContain(`/menu/${BUSINESS_A}/t1`);
    expect(state.audits).toEqual(["table.qr.replace"]); // the replacement is recorded with the change
  });

  it("does not touch another business's table", async () => {
    const result = await replaceTableQR("t2");

    expect(result).toEqual({ success: false, error: "Table not found" });
    expect(table("t2").public_token).toBe("tok-t2");
    expect(table("t2").legacy_redirect).toBe(true);
    expect(state.audits).toEqual([]); // nothing changed, nothing recorded
  });

  it("makes the old /menu/<business>/<table> URL stop resolving", async () => {
    expect(await getTableTokenByIds(BUSINESS_A, "t1")).toBe("tok-t1");

    await replaceTableQR("t1");

    expect(await getTableTokenByIds(BUSINESS_A, "t1")).toBeNull();
  });
});

describe("createOrder", () => {
  const order = (tableId: string) => ({
    table_id: tableId,
    items: [],
  }) as unknown as Parameters<typeof createOrder>[0];

  it("rejects an archived table", async () => {
    await deleteTable("t1");

    expect(await createOrder(order("t1"))).toEqual({
      success: false,
      error: "Invalid table",
    });
  });

  it("rejects an inactive table", async () => {
    table("t1").is_active = false;

    expect((await createOrder(order("t1"))).error).toBe("Invalid table");
  });
});
