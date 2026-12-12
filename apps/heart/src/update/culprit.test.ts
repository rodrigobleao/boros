import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import {
  type BrokenRelease,
  breaksKey,
  type CulpritReport,
  CulpritService,
  MAX_BROKEN_RELEASES,
} from "./culprit";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** boros's repository with an origin: a good release, then the given cards merged by squash, each adding a file. */
function borosRepo(cards: string[]) {
  const root = tempDir("culprit");
  const origin = join(root, "origin.git");
  const repo = join(root, "boros");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "pipe" });
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@t");
  git(repo, "checkout", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# boros\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "chore: init");
  const good = git(repo, "rev-parse", "HEAD");
  for (const id of cards) {
    writeFileSync(join(repo, `${id}.txt`), `${id}\n`);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", `feat(${id}): card ${id} (#1)`);
  }
  git(repo, "commit", "-q", "--allow-empty", "-m", "chore(release): v0.4.2 (#2)");
  const bad = git(repo, "rev-parse", "HEAD");
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "remote", "set-head", "origin", "main");
  return { root, origin, repo, good, bad };
}

const card = (id: string): Card =>
  Card.parse({
    id,
    title: `Card ${id}`,
    project: "boros",
    repo: "boros",
    type: "feat",
    risk: "low",
    status: "done",
    version: "v0.4",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 1,
    acceptance: ["it works"],
    references: [],
    createdAt: "2026-12-12T00:00:00.000Z",
  });

/** The culprit service over a fake GitHub: pull requests are recorded and a merge moves origin's main. */
function harness(
  cards: string[],
  o: { ci?: "success" | "failure"; breaks?: number; diesInMergeWait?: boolean } = {},
) {
  const r = borosRepo(cards);
  const kv = new Map<string, string>();
  const repo = { name: "boros", path: r.repo, github: "me/boros" };
  const project: Project = { slug: "boros", name: "boros", repos: [repo] };
  const board = new Map(cards.map((id) => [id, card(id)]));
  const steps: string[] = [];
  const prs: Array<{ number: number; url: string; branch: string; title: string; merged: boolean }> = [];
  const comments: Array<{ card: string; body: string }> = [];
  const stops: Array<{ card: string; why: string; rerun: boolean }> = [];
  const reruns: Array<{ card: string; brief: string }> = [];
  const reports: CulpritReport[] = [];
  const warnings: string[] = [];
  let dies = o.diesInMergeWait ?? false;
  const merger = join(r.root, "merger");
  execFileSync("git", ["clone", "-q", r.origin, merger], { stdio: "pipe" });
  if (o.breaks) kv.set(breaksKey("boros", cards[0] ?? ""), String(o.breaks));
  const service = new CulpritService({
    kvGet: (key) => kv.get(key) ?? null,
    kvSet: (key, value) => kv.set(key, value),
    boros: () => ({ project, repo }),
    cards: async () => [...board.values()],
    backend: {
      openPullRequest: async (_p, _c, branch, _base, title) => {
        const pr = {
          number: prs.length + 1,
          url: `https://github.com/me/boros/pull/${prs.length + 1}`,
          branch,
          title,
        };
        prs.push({ ...pr, merged: false });
        steps.push("opened");
        return pr;
      },
      merge: async (_p, _c, number) => {
        const pr = prs.find((p) => p.number === number);
        if (!pr) throw new Error(`no pull request #${number}`);
        // As GitHub's squash merge of a branch already on main: main takes the branch's content.
        git(merger, "fetch", "-q", "origin");
        git(merger, "push", "-q", "origin", `origin/${pr.branch}:main`);
        pr.merged = true;
        steps.push("merged");
      },
      comment: async (_p, c, body) => {
        comments.push({ card: c.id, body });
      },
    },
    waitForChecks: async () => o.ci ?? "success",
    mergeLock: (fn) => {
      if (!dies) return fn();
      dies = false;
      return Promise.reject(new Error("the heart stopped"));
    },
    setCardStatus: async (_p, c, status) => {
      board.set(c.id, { ...c, status });
      steps.push(`${c.id} ${status}`);
    },
    recordStop: (_p, c, why, rerun) => {
      stops.push({ card: c.id, why, rerun });
    },
    rerun: async (_p, c, brief) => {
      reruns.push({ card: c.id, brief });
      steps.push(`${c.id} reruns`);
    },
    report: (report) => reports.push(report),
    worktreesDir: join(r.root, "worktrees"),
    warn: (line) => warnings.push(line),
  });
  const release = (over: Partial<BrokenRelease> = {}): BrokenRelease => ({
    kind: "rolled_back",
    from: r.good,
    to: r.bad,
    name: "v0.4.2",
    step: "failed its boot probe: boros: listing its cards: the card list answered garbage",
    log: "TypeError: cannot read the board\n    at listCards (backend.ts:12:3)",
    ...over,
  });
  const onMain = (file: string) => {
    git(merger, "fetch", "-q", "origin");
    return git(merger, "ls-tree", "--name-only", "origin/main").split("\n").includes(file);
  };
  return {
    ...r,
    kv,
    board,
    steps,
    prs,
    comments,
    stops,
    reruns,
    reports,
    warnings,
    service,
    release,
    onMain,
  };
}

describe("self-update culprit (HEART-96)", () => {
  it("reverts the only card merged since the previous good release on main, merged once CI is green, with no review round", async () => {
    const h = harness(["HEART-7"]);
    expect(h.service.take(h.release())).toBe(true);
    await h.service.idle();
    expect(h.prs).toEqual([
      expect.objectContaining({ title: 'Revert "feat(HEART-7): card HEART-7 (#1)"', merged: true }),
    ]);
    expect(h.onMain("HEART-7.txt")).toBe(false);
    expect(h.onMain("README.md")).toBe(true);
    expect(h.reports).toHaveLength(1);
    expect(h.reports[0]?.title).toBe("boros rolled back v0.4.2 and reverted HEART-7");
    // Taken once: the same broken release again changes nothing.
    expect(h.service.take(h.release())).toBe(false);
    expect(h.prs).toHaveLength(1);
    expect(h.warnings).toEqual([]);
  });

  it("does not merge the revert while CI is red", async () => {
    const h = harness(["HEART-7"], { ci: "failure" });
    h.service.take(h.release());
    await h.service.idle();
    expect(h.prs[0]?.merged).toBe(false);
    expect(h.onMain("HEART-7.txt")).toBe(true);
    expect(h.reruns).toEqual([]);
    expect(h.reports[0]?.title).toBe("boros rolled back v0.4.2: the revert of HEART-7 did not merge");
  });

  it("reverts nothing when several cards merged since the previous good release, and its incident lists them", async () => {
    const h = harness(["HEART-7", "FIX-3"]);
    h.service.take(h.release());
    await h.service.idle();
    expect(h.prs).toEqual([]);
    expect(h.stops).toEqual([]);
    expect(h.steps).toEqual([]);
    expect(h.onMain("HEART-7.txt") && h.onMain("FIX-3.txt")).toBe(true);
    expect(h.reports).toHaveLength(1);
    expect(h.reports[0]?.title).toBe("boros rolled back v0.4.2: nothing reverted");
    expect(h.reports[0]?.body).toContain("2 cards were merged since");
    expect(h.reports[0]?.body).toContain("FIX-3, HEART-7");
  });

  it("blocks the culprit as broke_self_update with the failing step's log, the load check output and the revert link, and runs it again from the new main with the failure as its brief", async () => {
    const h = harness(["HEART-7"]);
    h.service.take(
      h.release({ kind: "load_check", step: "the new heart does not load", log: "SyntaxError: x" }),
    );
    await h.service.idle();
    const url = h.prs[0]?.url ?? "";
    expect(h.stops).toEqual([expect.objectContaining({ card: "HEART-7", rerun: true })]);
    const stop = h.comments.find((c) => c.body.startsWith("### boros stopped this card"))?.body ?? "";
    expect(stop).toContain("**Cause:** `broke_self_update`");
    expect(stop).toContain("**Failing step:** the new heart does not load");
    expect(stop).toContain("SyntaxError: x");
    expect(stop).toContain(`**Revert:** ${url}`);
    // Blocked once the revert is open, run again only once it merged.
    expect(h.steps).toEqual(["opened", "HEART-7 blocked", "merged", "HEART-7 reruns"]);
    expect(h.reruns[0]?.brief).toContain("SyntaxError: x");
    expect(h.reruns[0]?.brief).toContain(url);
    expect(h.reports[0]?.body).toMatch(/^HEART-7 will run again from main/);
  });

  it("does not run a card again automatically once it broke 2 releases", async () => {
    const h = harness(["HEART-7"], { breaks: MAX_BROKEN_RELEASES - 1 });
    h.service.take(h.release());
    await h.service.idle();
    expect(h.prs[0]?.merged).toBe(true);
    expect(h.stops).toEqual([expect.objectContaining({ card: "HEART-7", rerun: false })]);
    expect(h.reruns).toEqual([]);
    expect(h.board.get("HEART-7")?.status).toBe("blocked");
    expect(h.comments.some((c) => c.body.includes("It broke 2 releases: boros does not run it again"))).toBe(
      true,
    );
    expect(h.reports[0]?.body).toContain("HEART-7 broke 2 releases: it is not run again automatically");
  });

  it("goes on with an opened revert after a restart, from the job it stored", async () => {
    const h = harness(["HEART-7"], { diesInMergeWait: true });
    h.service.take(h.release());
    await h.service.idle();
    expect(h.prs[0]?.merged).toBe(false);
    const stored = [...h.kv.entries()].map(([key, value]) => ({ key, value }));
    expect(h.service.pending(stored)).toEqual([h.bad]);
    await h.service.resume(h.bad);
    expect(h.prs).toHaveLength(1);
    expect(h.prs[0]?.merged).toBe(true);
    expect(h.steps).toEqual(["opened", "HEART-7 blocked", "merged", "HEART-7 reruns"]);
    expect(h.reports).toHaveLength(1);
    expect(h.service.pending([...h.kv.entries()].map(([key, value]) => ({ key, value })))).toEqual([]);
  });
});
