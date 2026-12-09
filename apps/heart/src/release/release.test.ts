import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EventName } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { CheckState, ReleaseHost } from "./host";
import { ReleaseService } from "./release";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

async function until(cond: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
}

const BRAIN = (entries: string) => `# Brain changelog\n\n## [Unreleased]\n\n### Changed\n${entries}\n`;

/** A GitHub stand-in over a local bare repository: pull requests merge by squash, tags are real git tags. */
class FakeHost implements ReleaseHost {
  main: CheckState = "success";
  pr: CheckState = "success";
  mergeError: Error | null = null;
  /** While set, CI on the release pull request never answers (a heart that stopped while waiting). */
  hold: Promise<never> | null = null;
  /** Runs once when CI on the release pull request is looked at (a card merging into main meanwhile). */
  duringPrChecks: (() => void) | null = null;
  prs: Array<{
    number: number;
    head: string;
    title: string;
    body: string;
    state: "open" | "closed" | "merged";
    sha?: string;
    comments: string[];
  }> = [];
  releases = new Map<string, string>();

  constructor(
    private readonly remote: string,
    private readonly scratch: string,
  ) {}

  async checks(_repo: string, ref: string): Promise<CheckState> {
    if (this.hold && ref.startsWith("chore/release-")) await this.hold;
    if (this.duringPrChecks && ref.startsWith("chore/release-")) {
      const during = this.duringPrChecks;
      this.duringPrChecks = null;
      during();
    }
    return ref.startsWith("chore/release-") ? this.pr : this.main;
  }
  async openPullRequest(_repo: string, head: string, _base: string, title: string, body: string) {
    const number = this.prs.length + 1;
    this.prs.push({ number, head, title, body, state: "open", comments: [] });
    return { number, url: `https://github.test/pull/${number}` };
  }
  private get(number: number) {
    const pr = this.prs.find((p) => p.number === number);
    if (!pr) throw new Error(`no pull request #${number}`);
    return pr;
  }
  async pullRequestState(_repo: string, number: number) {
    return this.get(number).state;
  }
  async closePullRequest(_repo: string, number: number, comment: string) {
    const pr = this.get(number);
    pr.comments.push(comment);
    pr.state = "closed";
  }
  async merge(_repo: string, number: number, title: string) {
    if (this.mergeError) throw this.mergeError;
    const pr = this.get(number);
    git(this.scratch, "fetch", "-q", "origin");
    git(this.scratch, "checkout", "-q", "-B", "main", "origin/main");
    git(this.scratch, "merge", "-q", "--squash", `origin/${pr.head}`);
    git(this.scratch, "commit", "-q", "-m", title);
    git(this.scratch, "push", "-q", "origin", "main");
    pr.sha = git(this.scratch, "rev-parse", "HEAD");
    pr.state = "merged";
  }
  async mergeCommit(_repo: string, number: number) {
    const sha = this.get(number).sha;
    if (!sha) throw new Error("not merged");
    return sha;
  }
  async tagCommit(_repo: string, tag: string) {
    try {
      return git(this.remote, "rev-parse", `refs/tags/${tag}`);
    } catch {
      return null;
    }
  }
  async createTag(_repo: string, tag: string, sha: string) {
    git(this.remote, "tag", tag, sha);
  }
  async hasRelease(_repo: string, tag: string) {
    return this.releases.has(tag);
  }
  async createRelease(_repo: string, tag: string, notes: string) {
    this.releases.set(tag, notes);
  }
}

function setup(opts: { dailyAt?: string; now?: Date } = {}) {
  const root = tempDir("release");
  const remote = join(root, "origin.git");
  const seed = join(root, "seed");
  const checkout = join(root, "checkout");
  const scratch = join(root, "scratch");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "clone", "-q", remote, seed);
  for (const dir of [seed]) {
    git(dir, "config", "user.name", "t");
    git(dir, "config", "user.email", "t@t");
  }
  mkdirSync(join(seed, "brain"));
  writeFileSync(join(seed, "brain/CHANGELOG.md"), BRAIN("- first brain entry\n"));
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "chore: init");
  git(seed, "push", "-q", "origin", "main");
  for (const dir of [checkout, scratch]) {
    git(root, "clone", "-q", remote, dir);
    git(dir, "config", "user.name", "t");
    git(dir, "config", "user.email", "t@t");
  }
  const commit = (subject: string, file = subject.replace(/\W+/g, "-"), body = "") => {
    git(seed, "pull", "-q", "--rebase", "origin", "main");
    writeFileSync(join(seed, file), subject);
    git(seed, "add", "-A");
    git(seed, "commit", "-q", "-m", body ? `${subject}\n\n${body}` : subject);
    git(seed, "push", "-q", "origin", "main");
  };
  const host = new FakeHost(remote, scratch);
  const kv = new Map<string, string>();
  const notes: Array<{ event: EventName; title: string; body: string }> = [];
  const problems: unknown[] = [];
  const clock = { now: opts.now ?? new Date(2026, 11, 9, 19, 0) };
  const service = () =>
    new ReleaseService({
      host,
      target: () => ({ project: "boros", path: checkout, github: "me/boros" }),
      worktreesDir: join(root, "worktrees"),
      dailyAt: () => opts.dailyAt ?? "18:00",
      kvGet: (k) => kv.get(k) ?? null,
      kvSet: (k, v) => kv.set(k, v),
      notify: (event, title, body) => notes.push({ event, title, body }),
      problem: (e) => problems.push(e),
      now: () => clock.now,
      checksPollMs: 1,
      checksTimeoutMs: 0,
      retryMs: 60_000,
    });
  return { root, remote, seed, commit, host, kv, notes, problems, clock, service, release: service() };
}

describe("cutting a release", () => {
  it("cuts v0.1.0 first: a changelog-only pull request, merged, its merge commit tagged, a GitHub release", async () => {
    const t = setup();
    t.commit("feat(HEART-1): a feature");
    t.commit("fix(FIX-1): a fix");
    expect(await t.release.run()).toEqual({ kind: "released", tag: "v0.1.0" });

    const pr = t.host.prs[0];
    expect(pr?.title).toBe("chore(release): v0.1.0");
    expect(pr?.state).toBe("merged");
    expect(git(t.remote, "show", "--name-only", "--format=", "main")).toBe("CHANGELOG.md");
    expect(git(t.remote, "rev-parse", "v0.1.0^{commit}")).toBe(pr?.sha);
    const changelog = git(t.remote, "show", "main:CHANGELOG.md");
    expect(changelog).toContain("## [Unreleased]");
    expect(changelog).toContain("### Added\n\n- a feature (HEART-1)");
    expect(changelog).toContain("### Fixed\n\n- a fix (FIX-1)");
    const notes = t.host.releases.get("v0.1.0") ?? "";
    expect(notes).toContain("- a feature (HEART-1)");
    expect(notes).toContain("## Brain\n\n### Changed\n\n- first brain entry");
  });

  it("bumps from the last tag and lists only the brain entries added since", async () => {
    const t = setup();
    t.commit("feat: one");
    await t.release.run();
    t.commit("fix: two");
    git(t.seed, "pull", "-q", "--rebase", "origin", "main");
    writeFileSync(join(t.seed, "brain/CHANGELOG.md"), BRAIN("- first brain entry\n- second brain entry\n"));
    git(t.seed, "commit", "-q", "-am", "docs: brain");
    git(t.seed, "push", "-q", "origin", "main");

    expect(await t.release.run()).toEqual({ kind: "released", tag: "v0.1.1" });
    const notes = t.host.releases.get("v0.1.1") ?? "";
    expect(notes).toContain("- two");
    expect(notes).not.toContain("- one");
    expect(notes).toContain("- second brain entry");
    expect(notes).not.toContain("first brain entry");
    const changelog = git(t.remote, "show", "main:CHANGELOG.md");
    expect(changelog.indexOf("## [0.1.1]")).toBeLessThan(changelog.indexOf("## [0.1.0]"));
  });

  it("cuts nothing while the latest commit of main is not green", async () => {
    const t = setup();
    t.commit("feat: one");
    t.host.main = "pending";
    expect(await t.release.run()).toEqual({ kind: "not_green", state: "pending" });
    t.host.main = "failure";
    expect(await t.release.run()).toEqual({ kind: "not_green", state: "failure" });
    expect(t.host.prs).toEqual([]);
  });

  it("cuts nothing with only docs, chore, test, ci, build or refactor commits", async () => {
    const t = setup();
    t.commit("docs: a");
    t.commit("refactor: b");
    expect(await t.release.run()).toEqual({ kind: "nothing" });
    expect(t.host.prs).toEqual([]);
  });

  it("tags nothing and says why when the release pull request fails CI, then retries", async () => {
    const t = setup();
    t.commit("fix: a");
    t.host.pr = "failure";
    expect(await t.release.run()).toMatchObject({ kind: "failed" });
    expect(t.host.prs[0]?.state).toBe("closed");
    expect(t.host.prs[0]?.comments[0]).toContain("Nothing was tagged");
    expect(t.notes).toEqual([
      expect.objectContaining({ event: "heart.problem", title: "Release v0.1.0 not cut" }),
    ]);
    expect(await t.host.tagCommit("", "v0.1.0")).toBeNull();

    t.host.pr = "success";
    expect(await t.release.run()).toEqual({ kind: "released", tag: "v0.1.0" });
  });

  it("prepares the release again when main moves while its pull request's CI runs", async () => {
    const t = setup();
    t.commit("fix(FIX-1): a fix");
    t.host.duringPrChecks = () => t.commit("feat(HEART-2): merged meanwhile");
    expect(await t.release.run()).toEqual({ kind: "superseded", tag: "v0.1.0" });
    expect(t.host.prs[0]?.state).toBe("closed");
    expect(t.host.prs[0]?.comments[0]).toContain("main moved");
    expect(await t.host.tagCommit("", "v0.1.0")).toBeNull();
    expect(t.notes).toEqual([]);

    expect(await t.release.run()).toEqual({ kind: "released", tag: "v0.1.0" });
    const changelog = git(t.remote, "show", "main:CHANGELOG.md");
    expect(changelog).toContain("- merged meanwhile (HEART-2)");
    expect(changelog).toContain("- a fix (FIX-1)");
  });

  it("tags nothing and says why when the release pull request cannot merge", async () => {
    const t = setup();
    t.commit("fix: a");
    t.host.mergeError = new Error("Base branch was modified");
    expect(await t.release.run()).toMatchObject({ kind: "failed" });
    expect(t.notes[0]?.body).toContain("Base branch was modified");
    expect(await t.host.tagCommit("", "v0.1.0")).toBeNull();
    expect(t.host.releases.size).toBe(0);
  });

  it("continues a release whose pull request was opened before a restart", async () => {
    const t = setup();
    t.commit("feat: a");
    // The first heart opens the pull request, then stops while it waits for CI.
    t.host.hold = new Promise<never>(() => {});
    void t.release.run();
    await until(() => t.kv.get("release:pending") !== undefined && t.kv.get("release:pending") !== "");
    t.host.hold = null;

    expect(await t.service().run()).toEqual({ kind: "released", tag: "v0.1.0" });
    expect(t.host.prs).toHaveLength(1);
    expect(t.host.releases.has("v0.1.0")).toBe(true);
  });
});

describe("when a release is due", () => {
  it("is due once the daily time has passed, and not again that day after a release", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 17, 59) });
    t.commit("feat: a");
    expect(t.release.due()).toBe(false);
    t.clock.now = new Date(2026, 11, 9, 18, 0);
    expect(t.release.due()).toBe(true);
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.host.releases.has("v0.1.0")).toBe(true);
    t.clock.now = new Date(2026, 11, 9, 23, 0);
    expect(t.release.due()).toBe(false);
    t.clock.now = new Date(2026, 11, 10, 18, 1);
    expect(t.release.due()).toBe(true);
  });

  it("is due at once after a rescue or a FIX card, before the daily time", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    t.commit("fix(FIX-9): a");
    expect(t.release.due()).toBe(false);
    t.release.patchDue();
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.host.releases.has("v0.1.0")).toBe(true);
    expect(t.release.due()).toBe(false);
  });

  it("waits before trying again after main was not green", async () => {
    const t = setup();
    t.commit("feat: a");
    t.host.main = "pending";
    t.release.maybeRelease();
    await t.release.settled();
    t.host.main = "success";
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.host.prs).toEqual([]);
    t.clock.now = new Date(t.clock.now.getTime() + 60_000);
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.host.releases.has("v0.1.0")).toBe(true);
    expect(t.problems).toEqual([]);
  });
});
