import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project, QueueEntryView } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { CheckState } from "../core/backend";
import { classifyCombined, QUEUE_BRANCH, testCombined } from "./combined";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();

/** A remote with main and one branch per card; each branch adds its own file (or edits README.md to conflict). */
function repo(branches: Record<string, Record<string, string>>, main: Record<string, string> = {}) {
  const root = tempDir("queue");
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["clone", "-q", remote, work], { stdio: "pipe" });
  git(work, "config", "user.name", "t");
  git(work, "config", "user.email", "t@t");
  writeFileSync(join(work, "README.md"), "# app\n");
  const write = (file: string, content: string) => {
    mkdirSync(join(work, file, ".."), { recursive: true });
    writeFileSync(join(work, file), content);
  };
  for (const [file, content] of Object.entries(main)) write(file, content);
  git(work, "add", "-A");
  git(work, "commit", "-qm", "init");
  git(work, "push", "-q", "origin", "HEAD:main");
  git(work, "remote", "set-head", "origin", "main");
  for (const [branch, files] of Object.entries(branches)) {
    git(work, "checkout", "-q", "-b", branch, "origin/main");
    for (const [file, content] of Object.entries(files)) write(file, content);
    git(work, "add", "-A");
    git(work, "commit", "-qm", branch);
    git(work, "push", "-q", "origin", branch);
  }
  git(work, "checkout", "-q", "main");
  const project: Project = {
    slug: "app",
    name: "App",
    repos: [{ name: "web", path: work, github: "me/app" }],
  } as Project;
  return { root, remote, work, project };
}

const entry = (card: string): QueueEntryView => ({
  project: "app",
  card,
  title: card,
  repo: "web",
  risk: "low",
  seq: 1,
  joinedAt: "2026-12-09T12:00:00Z",
  critical: false,
  dependsOn: [],
  files: [],
  diffSize: 1,
  pr: null,
  state: "queued",
});

/**
 * CI that fails whenever the tested commit holds bad.ts. `none`: no CI runs at all; `late`: the pushed commit's
 * checks only appear after two polls (#558); a CheckState: every reading says that.
 */
function deps(remote: string, root: string, ci: "files" | "none" | "late" | CheckState = "files") {
  const checked: string[] = [];
  const refs: string[] = [];
  let polls = 0;
  return {
    checked,
    refs,
    deps: {
      worktreesDir: join(root, "worktrees"),
      branchOf: (_p: string, card: string) => `feat/${card}`,
      pollMs: 1,
      noneGraceMs: ci === "late" ? 60_000 : 0,
      timeoutMs: 50,
      backend: {
        refChecks: async (_p: Project, _repo: string, sha: string): Promise<CheckState> => {
          refs.push(sha);
          if (ci === "none") return "none";
          if (ci === "late" && ++polls <= 2) return "none";
          if (ci !== "files" && ci !== "late") return ci;
          const files = git(remote, "ls-tree", "-r", "--name-only", sha).split("\n");
          checked.push(files.filter((f) => f.endsWith(".ts")).join(","));
          return files.includes("bad.ts") ? "failure" : "success";
        },
        refFailedJobs: async () => [{ job: "test", steps: [], log: "" }],
      },
    },
  };
}

describe("classifying a combined CI (one place, FIX-97 plugs in here)", () => {
  it("is red only when a run that happened failed", () => {
    expect(classifyCombined({ state: "failure", jobs: [{ job: "test", steps: [], log: "" }] })).toEqual({
      state: "failure",
      checks: ["test"],
    });
    for (const state of ["none", "cancelled", "pending", "timeout"] as const)
      expect(classifyCombined({ state, jobs: [] }).state).toBe("infra");
    expect(classifyCombined({ state: "success", jobs: [] })).toEqual({ state: "success" });
  });

  it("follows FIX-97's verdict: jobs that never ran or a flaky failure are not red", () => {
    const at = { signature: "s", startedAt: null };
    const billing = classifyCombined({
      state: "failure",
      jobs: [],
      verdict: { kind: "infrastructure", cause: "billing", detail: "spending limit", action: "pay", ...at },
    });
    expect(billing).toEqual({ state: "infra", why: "CI did not run: spending limit" });
    const flaky = classifyCombined({
      state: "failure",
      jobs: [{ job: "test", steps: [], log: "" }],
      verdict: { kind: "flaky", green: false, jobs: ["test"], ...at },
    });
    expect(flaky.state).toBe("infra");
    expect(
      classifyCombined({
        state: "failure",
        jobs: [],
        verdict: { kind: "code", failing: ["test › adds"], ...at },
      }),
    ).toEqual({ state: "failure", checks: ["test › adds"] });
  });
});

describe("testing queued cards together", () => {
  it("runs CI on their branches merged on top of the default branch", async () => {
    const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "b.ts": "b\n" } });
    const d = deps(r.remote, r.root);
    const got = await testCombined(d.deps, r.project, [entry("A"), entry("B")]);
    expect(got).toEqual({ state: "success", trees: { A: expect.any(String), B: expect.any(String) } });
    expect(d.checked).toEqual(["a.ts,b.ts"]);
    // B's tree is the one CI passed on: the queue's branch, holding both cards.
    expect(got.state === "success" && got.trees?.B).toBe(
      git(r.remote, "rev-parse", `${QUEUE_BRANCH}^{tree}`),
    );
  });

  it("names the checks that failed", async () => {
    const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "bad.ts": "b\n" } });
    const d = deps(r.remote, r.root);
    expect(await testCombined(d.deps, r.project, [entry("A"), entry("B")])).toEqual({
      state: "failure",
      checks: ["test"],
    });
  });

  it("names the card whose branch does not merge with the cards ahead", async () => {
    const r = repo({ "feat/A": { "README.md": "# one\n" }, "feat/B": { "README.md": "# two\n" } });
    const d = deps(r.remote, r.root);
    expect(await testCombined(d.deps, r.project, [entry("A"), entry("B")])).toEqual({
      state: "conflict",
      card: "B",
    });
  });

  it("never calls a combined commit green when no CI run appeared for it", async () => {
    const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "b.ts": "b\n" } });
    const d = deps(r.remote, r.root, "none");
    expect(await testCombined(d.deps, r.project, [entry("A"), entry("B")])).toEqual({
      state: "infra",
      why: "no CI run appeared for the combined commit",
    });
  });

  it("waits for the pushed commit's CI to appear before reading its result (#558)", async () => {
    const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "b.ts": "b\n" } });
    const d = deps(r.remote, r.root, "late");
    expect((await testCombined(d.deps, r.project, [entry("A"), entry("B")])).state).toBe("success");
    expect(new Set(d.refs)).toEqual(new Set([git(r.remote, "rev-parse", QUEUE_BRANCH)]));
  });

  it("counts a cancelled or unfinished combined CI as not run, never as red", async () => {
    for (const ci of ["cancelled", "pending"] as const) {
      const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "b.ts": "b\n" } });
      const got = await testCombined(deps(r.remote, r.root, ci).deps, r.project, [entry("A"), entry("B")]);
      expect(got.state).toBe("infra");
    }
  });

  it("renumbers the cards' new migrations in queue order, as they will merge", async () => {
    const registry = (...names: string[]) =>
      `${names.map((n) => `import "./migrations/${n}";`).join("\n")}\n`;
    const r = repo(
      {
        "feat/A": {
          "db/migrations/0002-a.ts": "export const version = 2;\n",
          "db/migrations.ts": registry("0001-init", "0002-a"),
        },
        "feat/B": {
          "db/migrations/0002-b.ts": "export const version = 2;\n",
          "db/migrations.ts": registry("0001-init", "0002-b"),
        },
      },
      {
        "db/migrations/0001-init.ts": "export const version = 1;\n",
        "db/migrations.ts": registry("0001-init"),
      },
    );
    const d = deps(r.remote, r.root);
    expect((await testCombined(d.deps, r.project, [entry("A"), entry("B")])).state).toBe("success");
    const tree = git(r.remote, "ls-tree", "-r", "--name-only", QUEUE_BRANCH).split("\n");
    expect(tree.filter((f) => f.startsWith("db/migrations/"))).toEqual([
      "db/migrations/0001-init.ts",
      "db/migrations/0002-a.ts",
      "db/migrations/0003-b.ts",
    ]);
    expect(git(r.remote, "show", `${QUEUE_BRANCH}:db/migrations.ts`)).toContain("0003-b");
  });

  it("never changes a card's own branch", async () => {
    const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "b.ts": "b\n" } });
    const before = git(r.remote, "rev-parse", "feat/A", "feat/B");
    await testCombined(deps(r.remote, r.root).deps, r.project, [entry("A"), entry("B")]);
    expect(git(r.remote, "rev-parse", "feat/A", "feat/B")).toBe(before);
  });
});
