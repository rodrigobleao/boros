import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Git } from "../git";
import { findCardBranch, findPullRequest } from "./runner";

const BRANCH = "feat/APP-1-card";

/** A clone with a bare origin: the card branch exists locally and on the remote, at the same commit. */
function repos() {
  const root = mkdtempSync(join(tmpdir(), "boros-retry-"));
  const origin = join(root, "origin.git");
  const code = join(root, "code");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, code);
  git(code, "config", "user.name", "t");
  git(code, "config", "user.email", "t@t");
  const commit = (message: string) => git(code, "commit", "-q", "--allow-empty", "-m", message);
  commit("init");
  git(code, "push", "-q", "origin", "HEAD:main");
  git(code, "checkout", "-q", "-b", BRANCH);
  commit("work");
  git(code, "push", "-q", "origin", BRANCH);
  return { origin, code, git, commit };
}

describe("the branch a retried card continues on", () => {
  it("is the local one when it only adds commits to the remote one", async () => {
    const r = repos();
    r.commit("not pushed");
    expect((await findCardBranch(new Git(r.code), BRANCH)).ref).toBe(`refs/heads/${BRANCH}`);
  });

  it("is the remote one when the pull request moved ahead", async () => {
    const r = repos();
    r.git(r.code, "reset", "-q", "--hard", "HEAD~1");
    expect((await findCardBranch(new Git(r.code), BRANCH)).ref).toBe(`refs/remotes/origin/${BRANCH}`);
  });

  it("is none once it is gone locally and on the remote", async () => {
    const r = repos();
    r.git(r.code, "checkout", "-q", "main");
    r.git(r.code, "branch", "-q", "-D", BRANCH);
    r.git(r.code, "push", "-q", "origin", "--delete", BRANCH);
    expect(await findCardBranch(new Git(r.code), BRANCH)).toEqual({ ref: null, remote: null });
  });
});

describe("finding an existing pull request", () => {
  it("returns the newest one whose head is the commit", async () => {
    const r = repos();
    const sha = r.git(r.code, "rev-parse", "HEAD");
    r.git(r.origin, "update-ref", "refs/pull/3/head", sha);
    r.git(r.origin, "update-ref", "refs/pull/12/head", sha);
    r.git(r.origin, "update-ref", "refs/pull/20/head", r.git(r.code, "rev-parse", "HEAD~1"));
    expect(await findPullRequest(new Git(r.code), sha)).toBe(12);
  });

  it("finds one whose head is any of the given commits", async () => {
    const r = repos();
    const before = r.git(r.code, "rev-parse", "HEAD");
    r.git(r.origin, "update-ref", "refs/pull/5/head", before);
    r.commit("pushed, not yet shown on the pull request");
    const pushed = r.git(r.code, "rev-parse", "HEAD");
    expect(await findPullRequest(new Git(r.code), pushed, before)).toBe(5);
  });

  it("returns nothing when no pull request has that head", async () => {
    const r = repos();
    expect(await findPullRequest(new Git(r.code), r.git(r.code, "rev-parse", "HEAD"))).toBeNull();
  });
});
