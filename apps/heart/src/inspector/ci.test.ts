import { describe, expect, it } from "vitest";
import type { FailedJob } from "../github/ci-log";
import { PAGE_CHARS } from "./page";
import { inspectorTools } from "./registry";
import type { CiTarget, InspectorContext } from "./types";

const card = { id: "APP-1", project: "app" };
const kv: Record<string, string> = {
  "pr:app/APP-1": JSON.stringify({ number: 7, branch: "feat/APP-1-x", url: "u" }),
};

function tool(ciJobs: InspectorContext["ciJobs"]) {
  const ctx = {
    project: "app",
    db: { kvGet: (k: string) => kv[k] ?? null },
    cards: { list: () => [{ card, updatedAt: "" }] },
    ciJobs,
  } as unknown as InspectorContext;
  const found = inspectorTools(ctx).find((t) => t.name === "inspect_ci");
  if (!found) throw new Error("no inspect_ci");
  return found;
}

const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const failed = (log: string): FailedJob[] => [
  {
    job: "test",
    steps: [{ name: "Run tests", startedAt: null, completedAt: null }],
    log: `${log}\nFAIL src/a.test.ts ${TOKEN}\n##[error]exit 1`,
  },
];

describe("inspect_ci", () => {
  it("returns the masked log of a card's failed job", async () => {
    const seen: CiTarget[] = [];
    const t = tool(async (_p, target) => {
      seen.push(target);
      return failed("");
    });
    const out = await t.handler({ target: "card", card: "APP-1" });
    expect(out).toContain("`test` at step `Run tests`");
    expect(out).toContain("FAIL src/a.test.ts");
    expect(out).not.toContain(TOKEN);
    expect(seen[0]).toMatchObject({ kind: "branch", branch: "feat/APP-1-x" });
  });

  it("finds a card by its pull request", async () => {
    const seen: CiTarget[] = [];
    const t = tool(async (_p, target) => {
      seen.push(target);
      return failed("");
    });
    expect(await t.handler({ target: "pr", pr: 7 })).toContain("FAIL src/a.test.ts");
    expect(await t.handler({ target: "pr", pr: 99 })).toContain(
      "No card of project app has pull request #99",
    );
  });

  it("reads the default branch", async () => {
    const seen: CiTarget[] = [];
    const t = tool(async (_p, target) => {
      seen.push(target);
      return failed("");
    });
    expect(await t.handler({ target: "default", repo: "web" })).toContain("FAIL");
    expect(seen[0]).toEqual({ kind: "default", repo: "web" });
  });

  it("pages a long log like every inspector tool", async () => {
    const long = Array.from({ length: 60 }, (_, i) => `line ${i} ${"x".repeat(150)}`).join("\n");
    const many = Array.from({ length: 4 }, (_, i) => ({ ...failed(long)[0], job: `job-${i}` }));
    const t = tool(async () => many as FailedJob[]);
    const first = await t.handler({ target: "card", card: "APP-1" });
    expect(first.length).toBeLessThanOrEqual(PAGE_CHARS);
    expect(first).toContain('cursor "');
    const cursor = /cursor "(\d+)"/.exec(first)?.[1];
    expect(await t.handler({ target: "card", card: "APP-1", cursor })).not.toBe(first);
  });
});
