import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { SpecGate, specOnDefaultBranch } from "./spec-gate";

const DIR = "specs/001-albums";
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

/** A repository on `main` with one commit; `withSpec` adds the spec folder in a second one. */
function repo(withSpec: boolean): string {
  const path = tempDir("boros-spec-gate-");
  git(path, "init", "-q", "-b", "main");
  git(path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  if (withSpec) {
    mkdirSync(join(path, DIR), { recursive: true });
    writeFileSync(join(path, DIR, "spec.md"), "# Albums\n");
    git(path, "add", "-A");
    git(path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "spec");
  }
  return path;
}

describe("specOnDefaultBranch", () => {
  it("finds a spec folder committed on the default branch", async () => {
    expect(await specOnDefaultBranch(repo(true), DIR)).toBe(true);
  });

  it("does not count a spec folder that is only on another branch or in the working tree", async () => {
    const path = repo(false);
    git(path, "checkout", "-q", "-b", "docs/spec");
    mkdirSync(join(path, DIR), { recursive: true });
    writeFileSync(join(path, DIR, "spec.md"), "# Albums\n");
    git(path, "add", "-A");
    git(path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "spec");
    expect(await specOnDefaultBranch(path, DIR)).toBe(false);
  });

  it("reads origin's default branch when the clone tracks one, fetching it while the spec is not there", async () => {
    const origin = repo(false);
    const clone = tempDir("boros-spec-gate-clone-");
    git(clone, "clone", "-q", origin, ".");
    expect(await specOnDefaultBranch(clone, DIR)).toBe(false);
    // The docs pull request merges on origin, and the clone has not fetched since.
    mkdirSync(join(origin, DIR), { recursive: true });
    writeFileSync(join(origin, DIR, "spec.md"), "# Albums\n");
    git(origin, "add", "-A");
    git(origin, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "spec");
    expect(await specOnDefaultBranch(clone, DIR)).toBe(true);
    // A spec only on the clone's local main is not merged.
    const local = tempDir("boros-spec-gate-clone-");
    git(local, "clone", "-q", repo(false), ".");
    mkdirSync(join(local, DIR), { recursive: true });
    writeFileSync(join(local, DIR, "spec.md"), "# Albums\n");
    git(local, "add", "-A");
    git(local, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "spec");
    expect(await specOnDefaultBranch(local, DIR)).toBe(false);
  });

  it("is false for a clone that does not exist", async () => {
    expect(await specOnDefaultBranch(join(tempDir("boros-spec-gate-"), "gone"), DIR)).toBe(false);
  });
});

describe("SpecGate", () => {
  function gate(answers: boolean[] | (() => Promise<boolean>)) {
    let now = 0;
    let settled = 0;
    const problems: string[] = [];
    let checks = 0;
    const g = new SpecGate({
      check: async () => {
        checks++;
        if (typeof answers === "function") return answers();
        return answers.shift() ?? false;
      },
      settled: () => {
        settled++;
      },
      now: () => now,
      problem: (_e, where) => problems.push(where),
      recheckMs: 1000,
    });
    return {
      g,
      at: (ms: number) => {
        now = ms;
      },
      settled: () => settled,
      checks: () => checks,
      problems,
    };
  }

  it("reads unknown until its first check settles, then wakes the scheduler", async () => {
    const t = gate([true]);
    expect(t.g.presence("/r", DIR)).toBe("unknown");
    expect(t.g.presence("/r", DIR)).toBe("unknown");
    await t.g.idle();
    expect(t.checks()).toBe(1);
    expect(t.settled()).toBe(1);
    expect(t.g.presence("/r", DIR)).toBe("merged");
  });

  it("checks a missing spec again only after the recheck interval", async () => {
    const t = gate([false, false, true]);
    t.g.presence("/r", DIR);
    await t.g.idle();
    expect(t.g.presence("/r", DIR)).toBe("missing");
    await t.g.idle();
    expect(t.checks()).toBe(1);
    t.at(1000);
    expect(t.g.presence("/r", DIR)).toBe("missing");
    await t.g.idle();
    expect(t.checks()).toBe(2);
    t.at(2000);
    t.g.presence("/r", DIR);
    await t.g.idle();
    expect(t.g.presence("/r", DIR)).toBe("merged");
    t.at(10_000);
    expect(t.g.presence("/r", DIR)).toBe("merged");
    expect(t.checks()).toBe(3);
  });

  it("keeps a card waiting when the check fails, and reports why", async () => {
    const t = gate(() => Promise.reject(new Error("git broke")));
    t.g.presence("/r", DIR);
    await t.g.idle();
    expect(t.g.presence("/r", DIR)).toBe("missing");
    expect(t.problems).toEqual([`checking whether ${DIR} is on the default branch of /r`]);
  });
});
