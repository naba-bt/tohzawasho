import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_COVERAGE, BASELINE_TODO } from "@/lib/audit/coverage";
import { isAuditAction } from "@/lib/audit/events";
import { ENTRY_POLICIES } from "@/lib/auth/entry-points";

// The audit coverage ratchet (docs/plans/audit-logging.md, section 11, test 5), modelled on entry-points.test.ts.
// Structural only: it shows that every entry point has been looked at and that what is claimed can be found in the
// source. It does not prove an event is written or shares the change's transaction (the behavioural tests do).

const ROOT = process.cwd();
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** From a declaration to the next top-level declaration: close enough to "the body" to look for calls. */
function spanOf(src: string, declaration: RegExp): string | null {
  const start = src.search(declaration);
  if (start < 0) return null;
  const rest = src.slice(start);
  const stop = rest.slice(1).search(/\n(?:export\s|async function\s|function\s|const\s|let\s|var\s|type\s|interface\s|class\s|enum\s)/);
  return stop < 0 ? rest : rest.slice(0, stop + 1);
}

function entrySpan(id: string): string {
  const [file, name] = id.split("#");
  const src = read(file);
  const span =
    spanOf(src, new RegExp(`^export\\s+(?:async\\s+)?function\\s+${name}\\b`, "m")) ??
    spanOf(src, new RegExp(`^export\\s+const\\s+${name}\\s*=`, "m"));
  if (!span) throw new Error(`cannot find ${id}`);
  return span;
}

const entries = Object.entries(AUDIT_COVERAGE);
const policyIds = Object.keys(ENTRY_POLICIES).sort();

describe("audit coverage: every entry point is classified", () => {
  it("lists every entry point in lib/auth/entry-points.ts", () => {
    const missing = policyIds.filter((id) => !(id in AUDIT_COVERAGE));
    expect(missing, `Classify these in lib/audit/coverage.ts:\n${missing.join("\n")}`).toEqual([]);
  });

  it("lists nothing that is not an entry point any more", () => {
    const stale = Object.keys(AUDIT_COVERAGE).filter((id) => !(id in ENTRY_POLICIES));
    expect(stale, `Remove these from lib/audit/coverage.ts:\n${stale.join("\n")}`).toEqual([]);
  });

  it("only names registered events", () => {
    const problems: string[] = [];
    for (const [id, c] of entries) {
      const events = c.status === "audited" || c.status === "todo" ? c.events : [];
      if ((c.status === "audited" || c.status === "todo") && events.length === 0) problems.push(`${id}: no events named`);
      for (const e of events) if (!isAuditAction(e)) problems.push(`${id}: ${e} is not in lib/audit/events.ts`);
    }
    expect(problems).toEqual([]);
  });

  it("gives every exemption its reason in words", () => {
    for (const [id, c] of entries) if (c.status === "exempt") expect(c.reason.trim().length, id).toBeGreaterThan(30);
  });
});

describe("audit coverage: audited entries", () => {
  it("names a writer that exists", () => {
    const problems: string[] = [];
    for (const [id, c] of entries) {
      if (c.status !== "audited") continue;
      for (const step of c.writer.at.split(">")) {
        const [file, name] = step.split("#");
        if (!file || !name || !existsSync(path.join(ROOT, file))) {
          problems.push(`${id}: writer file ${file} does not exist`);
          continue;
        }
        const src = read(file);
        if (!new RegExp(`(?:function\\s+${name}\\b|const\\s+${name}\\s*=|static\\s+async\\s+${name}\\b)`).test(src)) problems.push(`${id}: ${step} is not defined`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("direct writers call recordAudit or recordAuditAfter in the entry point itself", () => {
    const problems: string[] = [];
    for (const [id, c] of entries) {
      if (c.status !== "audited" || c.writer.kind !== "direct") continue;
      if (!/recordAudit(?:After)?\(/.test(entrySpan(id))) problems.push(`${id}: no recordAudit call in the entry point`);
    }
    expect(problems).toEqual([]);
  });

  // A service writer may be several steps: "a.ts#entryCalls>b.ts#writes". The entry point calls the first; each next one is
  // called from the one before it; the last writes through recordAudit, recordAuditAfter or recordTableEvent.
  const WRITES_AUDIT = /\b(?:recordAudit(?:After)?|recordTableEvent)\(/;
  it("service writers are called from the entry point and write through recordAudit", () => {
    const problems: string[] = [];
    for (const [id, c] of entries) {
      if (c.status !== "audited" || c.writer.kind !== "service") continue;
      const chain = c.writer.at.split(">");
      let caller = entrySpan(id);
      let last = "";
      for (const step of chain) {
        const [file, name] = step.split("#");
        if (!new RegExp(`\\b${name}\\(`).test(caller)) {
          problems.push(`${id}: does not call ${name}`);
          break;
        }
        last = spanOf(read(file), new RegExp(`(?:function\\s+${name}\\b|const\\s+${name}\\s*=|static\\s+async\\s+${name}\\b)`)) ?? "";
        caller = last;
      }
      if (!WRITES_AUDIT.test(last)) problems.push(`${id}: ${chain[chain.length - 1]} does not write an audit record`);
    }
    expect(problems).toEqual([]);
  });

  // The older writers keep writing account_audit_log and permission_audit_log; audit_feed (054) maps them to canonical names.
  const LEGACY_ACTION: Record<string, string> = {
    "account.create": "create",
    "account.remove": "remove",
    "account.username.change": "username_change",
    "account.password.reset": "password_reset",
    "invite.create": "invite_create",
  };
  it("legacy writers really write the legacy action the view maps to each canonical event", () => {
    const migration = read("db/local/054_audit_log.sql");
    const problems: string[] = [];
    for (const [id, c] of entries) {
      if (c.status !== "audited" || c.writer.kind !== "legacy") continue;
      const [file] = c.writer.at.split("#");
      const src = read(file);
      for (const event of c.events) {
        if (event === "permission.grant" || event === "permission.revoke") {
          if (!/INSERT INTO public\.permission_audit_log/.test(src)) problems.push(`${id}: ${file} does not write permission_audit_log`);
          if (!migration.includes(`'${event}'`)) problems.push(`${id}: the feed view does not map ${event}`);
          continue;
        }
        const legacy = LEGACY_ACTION[event];
        if (!legacy) {
          problems.push(`${id}: no legacy action known for ${event}; extend this test and the feed view together`);
          continue;
        }
        // The writer may call a helper that owns the audit call; look in the file that defines the audit helper too.
        const haystack = `${src}\n${read("lib/auth/accounts.ts")}\n${read("lib/auth/invites.ts")}`;
        if (!new RegExp(`action:\\s*"${legacy}"`).test(haystack)) problems.push(`${id}: nothing writes the legacy action "${legacy}"`);
        if (!migration.includes(`WHEN '${legacy}'`) || !migration.includes(`'${event}'`)) problems.push(`${id}: the feed view does not map "${legacy}" to ${event}`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("audit coverage: read-only entries", () => {
  // A warning sign, not proof: helpers can hide a write. A hit is resolved by classifying the entry as audited, exempt or todo.
  const WRITES = /\.(?:insert|update|upsert|delete)\(|\b(?:INSERT\s+INTO|UPDATE\s+public\.|DELETE\s+FROM)\b|withTransaction\(/;
  it("shows no sign of a write in the entry point itself", () => {
    const problems: string[] = [];
    for (const [id, c] of entries) {
      if (c.status !== "read-only") continue;
      if (WRITES.test(entrySpan(id))) problems.push(id);
    }
    expect(problems, `These look like writes; classify them in lib/audit/coverage.ts:\n${problems.join("\n")}`).toEqual([]);
  });
});

describe("audit coverage: the todo list only shrinks", () => {
  const todoIds = entries.filter(([, c]) => c.status === "todo").map(([id]) => id).sort();

  it("has no duplicate in the baseline", () => {
    expect(new Set(BASELINE_TODO).size).toBe(BASELINE_TODO.length);
  });

  it("does not add a todo (an entry may leave the list, never join it)", () => {
    const added = todoIds.filter((id) => !BASELINE_TODO.includes(id));
    expect(added, `New todo entries are not allowed. Audit them, or exempt them with a reason:\n${added.join("\n")}`).toEqual([]);
  });

  it("drops an entry from the baseline once it is no longer a todo", () => {
    const done = BASELINE_TODO.filter((id) => !todoIds.includes(id));
    expect(done, `Delete these from BASELINE_TODO in lib/audit/coverage.ts (they are now audited, exempt or gone):\n${done.join("\n")}`).toEqual([]);
  });
});
