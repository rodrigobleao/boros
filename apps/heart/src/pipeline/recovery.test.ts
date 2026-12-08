import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Git } from "../git";
import { cardStart, unusedBranch } from "./recovery";

const BRANCH = "feat/APP-1-card";

/** A clone with a bare origin and the card's branch, at one commit past main. */
function repos({ pushed }: { pushed: boolean }) {
  const root = tempDir("recovery");
  const origin = join(root, "origin.git");
  const code = join(root, "code");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, code);
  git(code, "config", "user.name", "t");
  git(code, "config", "user.email", "t@t");
  git(code, "commit", "-q", "--allow-empty", "-m", "init");
  git(code, "push", "-q", "origin", "HEAD:main");
  git(code, "checkout", "-q", "-b", BRANCH);
  git(code, "commit", "-q", "--allow-empty", "-m", "work");
  if (pushed) git(code, "push", "-q", "origin", BRANCH);
  git(code, "checkout", "-q", "main");
  return { code, git, work: git(code, "rev-parse", BRANCH) };
}

describe("where a card's run starts", () => {
  it.each([
    ["a run after a restart", { retry: false, fresh: false }],
    ["a retry", { retry: true, fresh: false }],
  ])("%s continues on the remote branch, even when the local one is gone", async (_, opts) => {
    const r = repos({ pushed: true });
    r.git(r.code, "branch", "-D", BRANCH);
    expect(await cardStart(new Git(r.code), BRANCH, opts)).toEqual({
      kind: "resume",
      ref: `refs/remotes/origin/${BRANCH}`,
      remote: r.work,
    });
  });

  it("a run after a restart keeps local commits that only add to the remote branch", async () => {
    const r = repos({ pushed: true });
    r.git(r.code, "checkout", "-q", BRANCH);
    r.git(r.code, "commit", "-q", "--allow-empty", "-m", "wip");
    expect(await cardStart(new Git(r.code), BRANCH, { retry: false, fresh: false })).toMatchObject({
      kind: "resume",
      ref: `refs/heads/${BRANCH}`,
    });
  });

  it("a new run starts fresh when the branch was never pushed; a retry keeps it", async () => {
    const r = repos({ pushed: false });
    const git = new Git(r.code);
    expect(await cardStart(git, BRANCH, { retry: false, fresh: false })).toEqual({ kind: "fresh" });
    expect(await cardStart(git, BRANCH, { retry: true, fresh: false })).toEqual({
      kind: "resume",
      ref: `refs/heads/${BRANCH}`,
      remote: null,
    });
  });

  it("only a restart from scratch starts fresh while the remote branch exists", async () => {
    const r = repos({ pushed: true });
    expect(await cardStart(new Git(r.code), BRANCH, { retry: true, fresh: true })).toEqual({ kind: "fresh" });
  });
});

describe("the branch of a card restarted from scratch", () => {
  it("is the name itself when no branch has it", async () => {
    const r = repos({ pushed: true });
    expect(await unusedBranch(new Git(r.code), "feat/APP-1-other")).toBe("feat/APP-1-other");
  });

  it("gets a number when the name is taken on the remote, never reusing the old branch", async () => {
    const r = repos({ pushed: true });
    r.git(r.code, "branch", "-D", BRANCH);
    expect(await unusedBranch(new Git(r.code), BRANCH)).toBe(`${BRANCH}-2`);
    r.git(r.code, "branch", `${BRANCH}-2`, "main");
    expect(await unusedBranch(new Git(r.code), BRANCH)).toBe(`${BRANCH}-3`);
  });
});
