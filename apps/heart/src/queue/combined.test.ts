import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project, QueueEntryView } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { CheckState } from "../core/backend";
import { testCombined } from "./combined";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();

/** A remote with main and one branch per card; each branch adds its own file (or edits README.md to conflict). */
function repo(branches: Record<string, Record<string, string>>) {
  const root = tempDir("queue");
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["clone", "-q", remote, work], { stdio: "pipe" });
  writeFileSync(join(work, "README.md"), "# app\n");
  git(work, "add", "-A");
  git(work, "commit", "-qm", "init");
  git(work, "push", "-q", "origin", "HEAD:main");
  git(work, "remote", "set-head", "origin", "main");
  for (const [branch, files] of Object.entries(branches)) {
    git(work, "checkout", "-q", "-b", branch, "origin/main");
    for (const [file, content] of Object.entries(files)) writeFileSync(join(work, file), content);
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

/** CI that fails whenever the tested commit holds bad.ts; `none` when no CI runs at all. */
function deps(remote: string, root: string, ci: "files" | "none" = "files") {
  const checked: string[] = [];
  return {
    checked,
    deps: {
      worktreesDir: join(root, "worktrees"),
      branchOf: (_p: string, card: string) => `feat/${card}`,
      pollMs: 1,
      noneGraceMs: 0,
      backend: {
        refChecks: async (_p: Project, _repo: string, sha: string): Promise<CheckState> => {
          if (ci === "none") return "none";
          const files = git(remote, "ls-tree", "-r", "--name-only", sha).split("\n");
          checked.push(files.filter((f) => f.endsWith(".ts")).join(","));
          return files.includes("bad.ts") ? "failure" : "success";
        },
        refFailedJobs: async () => [{ runId: 1, job: "test", failedTests: [], log: "" }],
      },
    },
  };
}

describe("testing queued cards together", () => {
  it("runs CI on their branches merged on top of the default branch", async () => {
    const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "b.ts": "b\n" } });
    const d = deps(r.remote, r.root);
    expect(await testCombined(d.deps, r.project, [entry("A"), entry("B")])).toEqual({ state: "success" });
    expect(d.checked).toEqual(["a.ts,b.ts"]);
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

  it("says no CI ran when none shows on the combined branch", async () => {
    const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "b.ts": "b\n" } });
    const d = deps(r.remote, r.root, "none");
    expect(await testCombined(d.deps, r.project, [entry("A"), entry("B")])).toEqual({ state: "none" });
  });

  it("never changes a card's own branch", async () => {
    const r = repo({ "feat/A": { "a.ts": "a\n" }, "feat/B": { "b.ts": "b\n" } });
    const before = git(r.remote, "rev-parse", "feat/A", "feat/B");
    await testCombined(deps(r.remote, r.root).deps, r.project, [entry("A"), entry("B")]);
    expect(git(r.remote, "rev-parse", "feat/A", "feat/B")).toBe(before);
  });
});
