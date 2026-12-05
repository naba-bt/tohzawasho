import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ENTRY_POLICIES, summarize, type EntryPolicy } from "@/lib/auth/entry-points";
import { PERMISSION_ROLES } from "@/lib/auth/permissions";

// The guard-coverage check (phase 1 of docs/plans/rbac-google-oauth-and-roles.md).
//
// Every exported server action and every API route handler must be listed in lib/auth/entry-points.ts with
// the way it decides who may call it. This test reads the source and fails when
//   - something exported is not listed (a new action with no reviewed policy), or a listed id no longer exists;
//   - an entry marked `permission` does not call requirePermission with that permission;
//   - an entry still marked `legacy` or `gap` already calls requirePermission (promote it);
//   - a `delegate` route does not call the entry it says it delegates to;
//   - the number of `legacy` or `gap` entries grows.
// It checks the SHAPE of every guard. It does not prove a guard refuses the wrong caller: each conversion
// PR adds its own refusal tests (see analytics-access.test.ts).

const ROOT = process.cwd();
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function walk(dir: string, found: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (name === "node_modules" || name === ".next" || name.startsWith(".")) continue;
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, found);
    else if (/\.(ts|tsx)$/.test(name)) found.push(rel);
  }
  return found;
}

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

const USE_SERVER = /^(?:\s*\/\/[^\n]*\n|\s*\/\*[\s\S]*?\*\/)*\s*["']use server["']/;
const FUNCTION_EXPORT = /^export\s+(?:async\s+)?function\s+(\w+)/gm;
const CONST_EXPORT = /^export\s+const\s+(\w+)\s*=/gm;
// A form of export this scanner cannot see. Refuse it instead of silently missing entry points.
const UNSCANNABLE_EXPORT = /^export\s+(?:default\b|\*|\{)/m;

interface Found {
  id: string;
  file: string;
  name: string;
  isRoute: boolean;
}

function discover(): { entries: Found[]; unscannable: string[] } {
  const files = [...walk("app"), ...walk("lib"), ...walk("components")];
  const entries: Found[] = [];
  const unscannable: string[] = [];
  for (const file of files) {
    const isRoute = /(^|\/)route\.ts$/.test(file);
    const src = read(file);
    const isAction = USE_SERVER.test(src);
    if (!isRoute && !isAction) continue;
    if (UNSCANNABLE_EXPORT.test(src)) unscannable.push(file);
    const names = new Set<string>();
    for (const re of [FUNCTION_EXPORT, CONST_EXPORT]) {
      re.lastIndex = 0;
      for (const match of src.matchAll(re)) names.add(match[1]);
    }
    for (const name of names) {
      if (isRoute && !HTTP_METHODS.includes(name)) continue; // `dynamic`, `runtime` and the like
      entries.push({ id: `${file}#${name}`, file, name, isRoute });
    }
  }
  return { entries, unscannable };
}

/** From a declaration to the next top-level declaration: close enough to "the body" to look for calls. */
function spanOf(src: string, declaration: RegExp): string | null {
  const start = src.search(declaration);
  if (start < 0) return null;
  const rest = src.slice(start);
  const stop = rest.slice(1).search(/\n(?:export\s|async function\s|function\s|const\s|let\s|var\s|type\s|interface\s|class\s|enum\s)/);
  return stop < 0 ? rest : rest.slice(0, stop + 1);
}

function entrySpan(found: Found): string {
  const src = read(found.file);
  const span =
    spanOf(src, new RegExp(`^export\\s+(?:async\\s+)?function\\s+${found.name}\\b`, "m")) ??
    spanOf(src, new RegExp(`^export\\s+const\\s+${found.name}\\s*=`, "m"));
  if (!span) throw new Error(`cannot find ${found.id}`);
  return span;
}

const callsRequirePermission = (code: string, permission?: string) =>
  permission
    ? new RegExp(`requirePermission(?:ForRoute)?\\(\\s*["']${permission.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`).test(code)
    : /requirePermission(?:ForRoute)?\(/.test(code);

/** The source without import statements and comments, so only code that runs is looked at. */
const codeOnly = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];?/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?/gm, "")
    .replace(/\/\/.*$/gm, "");

const { entries: discovered, unscannable } = discover();
const discoveredIds = discovered.map((e) => e.id).sort();
const listedIds = Object.keys(ENTRY_POLICIES).sort();
const byId = new Map(discovered.map((e) => [e.id, e]));
const listed = Object.entries(ENTRY_POLICIES) as [string, EntryPolicy][];

describe("entry point manifest: coverage", () => {
  it("scans something (the scanner itself is not broken)", () => {
    expect(discovered.length).toBeGreaterThan(100);
    expect(discovered.some((e) => e.isRoute)).toBe(true);
    expect(discovered.some((e) => !e.isRoute)).toBe(true);
  });

  it("finds no export it cannot read (export default, export *, export { })", () => {
    expect(unscannable).toEqual([]);
  });

  it("lists every exported server action and route handler", () => {
    const missing = discoveredIds.filter((id) => !(id in ENTRY_POLICIES));
    expect(missing, `Add these to lib/auth/entry-points.ts with a reviewed policy:\n${missing.join("\n")}`).toEqual([]);
  });

  it("lists nothing that no longer exists", () => {
    const stale = listedIds.filter((id) => !byId.has(id));
    expect(stale, `Remove these from lib/auth/entry-points.ts:\n${stale.join("\n")}`).toEqual([]);
  });
});

describe("entry point manifest: policies", () => {
  it("only names permissions that exist (or marks one as planned with `new:`)", () => {
    const problems: string[] = [];
    const known = Object.keys(PERMISSION_ROLES);
    for (const [id, policy] of listed) {
      const targets =
        policy.guard === "permission"
          ? [policy.permission]
          : policy.guard === "legacy" || policy.guard === "gap"
            ? ([] as string[]).concat(policy.target as string | string[])
            : [];
      for (const target of targets) {
        if (target.startsWith("new:")) {
          if (!/^new:[a-z][a-z.:-]*$/.test(target)) problems.push(`${id}: odd planned permission ${target}`);
        } else if (!known.includes(target)) {
          problems.push(`${id}: unknown permission ${target}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("gives every legacy, gap and exception entry its reason in words", () => {
    const problems: string[] = [];
    for (const [id, policy] of listed) {
      const text =
        policy.guard === "legacy" ? policy.how : policy.guard === "gap" ? policy.issue : policy.guard === "exception" ? policy.reason : null;
      if (text !== null && text.trim().length < 20) problems.push(`${id}: reason too short`);
    }
    expect(problems).toEqual([]);
  });

  it("keeps staff-facing exceptions honest: a customer, public or self entry never uses a role guard", () => {
    const problems: string[] = [];
    for (const [id, policy] of listed) {
      if (policy.guard !== "exception") continue;
      if (!["customer", "public", "self"].includes(policy.kind)) continue;
      const found = byId.get(id);
      if (!found) continue;
      const span = entrySpan(found);
      if (/requireRole\(|requirePermission(?:ForRoute)?\(/.test(span)) {
        problems.push(`${id}: marked ${policy.kind} but calls a role guard; list it as permission or legacy`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("entry point manifest: converted entries", () => {
  it("calls requirePermission with the listed permission (directly or through its named helper)", () => {
    const problems: string[] = [];
    for (const [id, policy] of listed) {
      if (policy.guard !== "permission") continue;
      const found = byId.get(id);
      if (!found) continue;
      const span = entrySpan(found);
      if (policy.helper) {
        const helper = spanOf(read(found.file), new RegExp(`^(?:async\\s+)?function\\s+${policy.helper}\\b`, "m"));
        if (!helper || !callsRequirePermission(helper, policy.permission)) {
          problems.push(`${id}: helper ${policy.helper} does not call requirePermission("${policy.permission}")`);
        }
        if (!new RegExp(`\\b${policy.helper}\\(`).test(span)) problems.push(`${id}: does not call its helper ${policy.helper}`);
      } else if (!callsRequirePermission(span, policy.permission)) {
        problems.push(`${id}: does not call requirePermission("${policy.permission}")`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("is promoted as soon as it calls requirePermission (no legacy or gap entry already converted)", () => {
    const problems: string[] = [];
    for (const [id, policy] of listed) {
      if (policy.guard !== "legacy" && policy.guard !== "gap") continue;
      const found = byId.get(id);
      if (found && callsRequirePermission(entrySpan(found))) {
        problems.push(`${id}: calls requirePermission, so mark it as a \`permission\` entry`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("entry point manifest: delegating entries", () => {
  it("follows each delegate chain to a real policy (no cycle, no unlisted entry), and really calls the next link", () => {
    const problems: string[] = [];
    for (const [id, policy] of listed) {
      if (policy.guard !== "delegate") continue;

      const seen = new Set([id]);
      let next: EntryPolicy | undefined = policy;
      while (next && next.guard === "delegate") {
        if (seen.has(next.to)) {
          problems.push(`${id}: delegate cycle at ${next.to}`);
          break;
        }
        seen.add(next.to);
        next = ENTRY_POLICIES[next.to];
        if (!next) problems.push(`${id}: the chain ends at an unlisted entry`);
      }

      const found = byId.get(id);
      if (!found) continue;
      // A route is the whole file, but a name on an import line or in a comment is not a call: only `name(` counts.
      const code = codeOnly(found.isRoute ? read(found.file) : entrySpan(found));
      if (!policy.calls.some((name) => new RegExp(`\\b${name}\\s*\\(`).test(code))) {
        problems.push(`${id}: does not call any of ${policy.calls.join(", ")}`);
      }
    }
    expect(problems).toEqual([]);
  });
});

// The ratchet. Lower these numbers as entries are converted; raising one needs a reason in the PR.
// Set to what the manifest holds now, so a new entry cannot be added without a guard in the headroom of a number that was
// set when there was more to convert.
const MAX_LEGACY = 5;
const MAX_GAP = 0;
// legacy + gap together: promoting a gap to legacy (a fix) moves one between the two, never adds to the total.
const MAX_UNCONVERTED = 5;

describe("entry point manifest: progress", () => {
  it("never has more legacy or gap entries than the recorded ceiling", () => {
    const counts = summarize();
    expect(counts.legacy).toBeLessThanOrEqual(MAX_LEGACY);
    expect(counts.gap).toBeLessThanOrEqual(MAX_GAP);
    expect(counts.legacy + counts.gap).toBeLessThanOrEqual(MAX_UNCONVERTED);
  });

  it("covers every discovered entry exactly once", () => {
    const counts = summarize();
    const total = counts.permission + counts.legacy + counts.gap + counts.delegate + counts.exception;
    expect(total).toBe(discovered.length);
  });
});
