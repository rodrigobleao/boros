import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EventName } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { CheckState, ReleaseHost } from "./host";
import { type ReleaseDeps, type ReleaseEvent, ReleaseService } from "./release";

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
  /** The merge goes through on GitHub, but its answer never comes back (FIX-246). */
  mergeHangs = false;
  /** How often CI on the release pull request, merge and createTag were asked. */
  prChecksAsked = 0;
  mergesAsked = 0;
  tagsCreated = 0;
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
  stable = new Set<string>();

  constructor(
    private readonly remote: string,
    private readonly scratch: string,
  ) {}

  async checks(_repo: string, ref: string): Promise<CheckState> {
    if (ref.startsWith("chore/release-")) this.prChecksAsked++;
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
    this.mergesAsked++;
    if (this.mergeError) throw this.mergeError;
    const pr = this.get(number);
    git(this.scratch, "fetch", "-q", "origin");
    git(this.scratch, "checkout", "-q", "-B", "main", "origin/main");
    git(this.scratch, "merge", "-q", "--squash", `origin/${pr.head}`);
    git(this.scratch, "commit", "-q", "-m", title);
    git(this.scratch, "push", "-q", "origin", "main");
    pr.sha = git(this.scratch, "rev-parse", "HEAD");
    pr.state = "merged";
    if (this.mergeHangs) await new Promise<never>(() => {});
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
    this.tagsCreated++;
    git(this.remote, "tag", tag, sha);
  }
  async hasRelease(_repo: string, tag: string) {
    return this.releases.has(tag);
  }
  async createRelease(_repo: string, tag: string, notes: string, kind?: { stable: boolean }) {
    this.releases.set(tag, notes);
    if (kind?.stable) this.stable.add(tag);
  }
  async deleteRelease(_repo: string, tag: string) {
    this.releases.delete(tag);
    this.stable.delete(tag);
  }
  async deleteTag(_repo: string, tag: string) {
    git(this.remote, "tag", "-d", tag);
  }
}

function setup(
  opts: { dailyAt?: string; now?: Date; mergeLock?: <T>(fn: () => Promise<T>) => Promise<T> } = {},
) {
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
  const health = {
    running: null as string | null,
    blocked: [] as string[],
    bootFailed: [] as string[],
    mainRed: false,
  };
  const events: ReleaseEvent[] = [];
  const deps: ReleaseDeps = {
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
    stableAfterHours: () => 96,
    running: async () => health.running,
    blocked: () => health.blocked,
    bootFailed: (tag) => health.bootFailed.includes(tag),
    mainRed: () => health.mainRed,
    record: (e) => events.push(e),
    ...(opts.mergeLock ? { mergeLock: opts.mergeLock } : {}),
  };
  const service = () => new ReleaseService(deps);
  /** Tag main's tip on the remote, as an earlier release would have. */
  const tag = (name: string) => {
    git(seed, "pull", "-q", "--rebase", "origin", "main");
    git(seed, "tag", name);
    git(seed, "push", "-q", "origin", name);
  };
  return {
    root,
    remote,
    seed,
    commit,
    tag,
    host,
    kv,
    notes,
    problems,
    clock,
    health,
    events,
    deps,
    service,
    release: service(),
  };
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

describe("a release step that never answers (FIX-246)", () => {
  const MINUTE = 60_000;
  const later = (t: ReturnType<typeof setup>, minutes: number) => {
    t.clock.now = new Date(t.clock.now.getTime() + minutes * MINUTE);
  };
  /** One lock at a time, like the heart's merge lock. */
  const serialLock = () => {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(fn: () => Promise<T>): Promise<T> => {
      const run = tail.then(fn);
      tail = run.catch(() => undefined);
      return run;
    };
  };

  it("abandons a step past release.stepTimeoutMinutes, records it and retries on the next tick", async () => {
    const t = setup();
    t.commit("fix(FIX-1): a fix");
    t.host.hold = new Promise<never>(() => {});
    t.release.patchDue();
    t.release.maybeRelease();
    await until(() => t.host.prChecksAsked === 1);
    expect(t.host.prChecksAsked).toBe(1);

    later(t, 19);
    t.release.maybeRelease();
    expect(t.release.isBusy()).toBe(true);
    expect(t.release.stepNote()).toBe('Release step "reading CI of chore/release-v0.1.0" runs for 19 min.');
    expect(t.notes).toEqual([]);

    later(t, 1);
    t.host.hold = null;
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.notes).toEqual([
      expect.objectContaining({ event: "heart.problem", title: "A release step ran too long" }),
    ]);
    expect(t.notes[0]?.body).toContain('"reading CI of chore/release-v0.1.0" ran 20 min');
    expect(t.host.releases.has("v0.1.0")).toBe(true);
    expect(t.host.prs).toHaveLength(1);
    expect(t.problems).toEqual([]);
  });

  it("names the abandoned step for the stuck-update alert until a release goes through", async () => {
    const t = setup();
    t.commit("fix(FIX-1): a fix");
    t.host.hold = new Promise<never>(() => {});
    t.release.patchDue();
    t.release.maybeRelease();
    await until(() => t.host.prChecksAsked === 1);
    later(t, 20);
    t.host.hold = null;
    t.host.pr = "failure";
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.release.stepNote()).toBe(
      'Release step "reading CI of chore/release-v0.1.0" ran 20 min and was abandoned.',
    );
  });

  it("tags once a release pull request merged while its CI check never answered", async () => {
    const t = setup();
    t.commit("fix(FIX-1): a fix");
    t.host.hold = new Promise<never>(() => {});
    t.release.patchDue();
    t.release.maybeRelease();
    await until(() => t.host.prChecksAsked === 1);
    // Someone merges the release pull request on GitHub meanwhile.
    await t.host.merge("me/boros", 1, "chore(release): v0.1.0 (#1)");

    later(t, 20);
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.host.tagsCreated).toBe(1);
    expect(t.host.releases.has("v0.1.0")).toBe(true);

    later(t, 60);
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.host.tagsCreated).toBe(1);
    expect(git(t.remote, "rev-parse", "v0.1.0^{commit}")).toBe(t.host.prs[0]?.sha);
  });

  it("tags once a merge that went through but never answered, and lets the merge lock go", async () => {
    const lock = serialLock();
    const t = setup({ mergeLock: lock });
    t.commit("fix(FIX-1): a fix");
    t.host.mergeHangs = true;
    t.release.patchDue();
    t.release.maybeRelease();
    await until(() => t.host.mergesAsked === 1);
    expect(t.host.prs[0]?.state).toBe("merged");

    later(t, 20);
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.notes[0]?.body).toContain('"waiting for the merge lock"');
    expect(t.host.tagsCreated).toBe(1);
    expect(t.host.mergesAsked).toBe(1);
    expect(t.host.releases.has("v0.1.0")).toBe(true);
    // A card merging next is not kept waiting by the hung merge.
    expect(await lock(async () => "card merged")).toBe("card merged");

    later(t, 60);
    t.release.maybeRelease();
    await t.release.settled();
    expect(t.host.tagsCreated).toBe(1);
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

  it("is due at once after a rescue or a critical card, before the daily time", async () => {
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

describe("a patch release due from main itself (FIX-230)", () => {
  /** A commit on main that changes `file` (folders made as needed), merged by a card or not. */
  const change = (t: ReturnType<typeof setup>, subject: string, file: string) => {
    git(t.seed, "pull", "-q", "--rebase", "origin", "main");
    mkdirSync(dirname(join(t.seed, file)), { recursive: true });
    writeFileSync(join(t.seed, file), `${subject}\n`);
    git(t.seed, "add", "-A");
    git(t.seed, "commit", "-q", "-m", subject);
    git(t.seed, "push", "-q", "origin", "main");
  };
  /** One tick of the heart: main is looked at, and a due release goes out. */
  const tick = async (t: ReturnType<typeof setup>) => {
    t.release.maybeRelease();
    await t.release.settled();
  };
  const minutes = (t: ReturnType<typeof setup>, n: number) => {
    t.clock.now = new Date(t.clock.now.getTime() + n * 60_000);
  };

  it("makes a patch release due for a fix merged outside any card, after its batch window", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    change(t, "fix: pushed straight to main", "notes/a.md");
    await tick(t);
    expect(t.release.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 9, 0), merges: 1 });
    expect(t.host.prs).toEqual([]);
    minutes(t, 60);
    await tick(t);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(t.problems).toEqual([]);
  });

  it("makes a patch release due for a perf commit or any change to apps/heart", async () => {
    const perf = setup({ now: new Date(2026, 11, 9, 8, 0) });
    change(perf, "perf: faster", "notes/a.md");
    await tick(perf);
    expect(perf.release.patchBatch()?.merges).toBe(1);

    const heart = setup({ now: new Date(2026, 11, 9, 8, 0) });
    change(heart, "refactor: tidy the heart", "apps/heart/src/a.ts");
    await tick(heart);
    expect(heart.release.patchBatch()?.merges).toBe(1);
  });

  it("makes none due for chore or docs commits only", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    change(t, "docs: a page", "docs/a.md");
    change(t, "chore: a script", "scripts/a.sh");
    await tick(t);
    expect(t.release.patchBatch()).toBeNull();
    expect(t.release.due()).toBe(false);
  });

  it("makes none due for a fix that is already released", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    change(t, "fix: released already", "notes/a.md");
    t.tag("v0.3.2");
    change(t, "docs: after the release", "docs/a.md");
    await tick(t);
    expect(t.release.patchBatch()).toBeNull();
  });

  it("goes out once for every merge in the window, after the window of the first", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    change(t, "fix(FIX-1): first", "notes/a.md");
    t.release.merged();
    await tick(t);
    minutes(t, 30);
    change(t, "fix(FIX-2): second", "notes/b.md");
    t.release.merged();
    await tick(t);
    expect(t.release.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 9, 0), merges: 2 });
    minutes(t, 29);
    await tick(t);
    expect(t.host.prs).toEqual([]);
    minutes(t, 1);
    await tick(t);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(t.host.releases.get("v0.1.0")).toContain("first");
    expect(t.host.releases.get("v0.1.0")).toContain("second");
    // The released merges leave the batch: nothing more goes out.
    minutes(t, 120);
    await tick(t);
    expect(t.release.patchBatch()).toBeNull();
    expect(t.host.prs).toHaveLength(1);
  });

  it("follows release.patchBatchMinutes", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    const release = new ReleaseService({ ...t.deps, patchBatchMs: () => 10 * 60_000 });
    change(t, "fix: short window", "notes/a.md");
    release.maybeRelease();
    await release.settled();
    expect(release.patchBatch()?.applyAt).toEqual(new Date(2026, 11, 9, 8, 10));
  });

  it("releases at once a merge that changes apps/heart/src/update/** or the recovery code", async () => {
    for (const file of ["apps/heart/src/update/updater.ts", "apps/heart/src/pipeline/recovery.ts"]) {
      const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
      change(t, "refactor(HEART-9): urgent code", file);
      t.release.merged();
      await tick(t);
      expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    }
  });

  it("releases at once a merged critical card or rescue, without waiting for the batch", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    change(t, "fix(FIX-1): batched", "notes/a.md");
    await tick(t);
    expect(t.host.prs).toEqual([]);
    change(t, "feat(HEART-2): critical", "notes/b.md");
    t.release.merged();
    t.release.patchDue();
    expect(t.release.patchBatch()).toBeNull();
    await tick(t);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
  });
});

describe("release numbers: MAJOR.STABLE.DAILY (HEART-110)", () => {
  it("bumps only the third number after v0.3.2, whatever mix of feat!, feat and fix", async () => {
    const t = setup();
    t.commit("feat: before");
    t.tag("v0.3.2");
    t.commit("feat(api)!: breaking");
    t.commit("feat: a feature");
    t.commit("fix: a fix", "fix-file", "BREAKING CHANGE: also breaking");
    expect(await t.release.run()).toEqual({ kind: "released", tag: "v0.3.3" });
    expect(t.host.stable.has("v0.3.3")).toBe(false);
  });

  it("marks the first release, v0.1.0, stable", async () => {
    const t = setup();
    t.commit("feat!: first");
    expect(await t.release.run()).toEqual({ kind: "released", tag: "v0.1.0" });
    expect(t.host.stable.has("v0.1.0")).toBe(true);
  });

  /** A heart running v0.3.5 (dailies v0.3.1… since the stable v0.3.0), and a service that saw it start. */
  async function running(t: ReturnType<typeof setup>) {
    t.commit("feat: stable base");
    t.tag("v0.3.0");
    t.commit("feat(HEART-1): first daily thing");
    t.tag("v0.3.1");
    t.commit("fix(FIX-2): second daily thing");
    t.tag("v0.3.5");
    // The changelog the dailies wrote, as it is at v0.3.5.
    git(t.seed, "pull", "-q", "--rebase", "origin", "main");
    writeFileSync(
      join(t.seed, "CHANGELOG.md"),
      "# Changelog\n\n## [Unreleased]\n\n## [0.3.5] - 2026-12-08\n\n### Fixed\n\n- second daily thing (FIX-2)\n\n## [0.3.1] - 2026-12-07\n\n### Added\n\n- first daily thing (HEART-1)\n\n## [0.3.0] - 2026-12-01\n\n### Added\n\n- stable base\n",
    );
    git(t.seed, "add", "-A");
    git(t.seed, "commit", "-q", "-m", "chore(release): v0.3.5");
    git(t.seed, "tag", "-f", "v0.3.5");
    git(t.seed, "push", "-q", "-f", "origin", "main", "v0.3.5");
    t.kv.set("release:last-at", t.clock.now.toISOString());
    t.health.running = "v0.3.5";
    const service = t.service();
    await until(() => {
      service.maybeRelease();
      return service.window()?.tag === "v0.3.5";
    });
    return service;
  }

  /** Hours later; `quiet`: the day's release was already cut, so only the promotion runs. */
  const later = (t: ReturnType<typeof setup>, hours: number, quiet = true) => {
    t.clock.now = new Date(t.clock.now.getTime() + hours * 3_600_000);
    if (quiet) t.kv.set("release:last-at", t.clock.now.toISOString());
  };

  it("promotes a daily that ran 96 hours healthy to the next stable on the same commit", async () => {
    const t = setup();
    const service = await running(t);
    later(t, 94);
    service.maybeRelease();
    await service.settled();
    expect(t.host.releases.has("v0.4.0")).toBe(false);

    // The day's release is due but has nothing to release: the promotion still runs.
    later(t, 2, false);
    expect(service.due()).toBe(true);
    service.maybeRelease();
    await service.settled();
    expect(t.problems).toEqual([]);
    expect(git(t.remote, "rev-parse", "v0.4.0^{commit}")).toBe(git(t.remote, "rev-parse", "v0.3.5^{commit}"));
    expect(t.host.stable.has("v0.4.0")).toBe(true);
    const notes = t.host.releases.get("v0.4.0") ?? "";
    expect(notes).toContain("## [0.4.0]");
    expect(notes).toContain("- first daily thing (HEART-1)");
    expect(notes).toContain("- second daily thing (FIX-2)");
    expect(notes).not.toContain("stable base");
    expect(t.events).toEqual([expect.objectContaining({ kind: "promoted", tag: "v0.4.0", from: "v0.3.5" })]);

    // Promoted once only.
    later(t, 24);
    service.maybeRelease();
    await service.settled();
    expect(t.events).toHaveLength(1);

    // The next daily continues from the stable one, and the changelog gets the stable section.
    t.commit("fix: after the promotion");
    t.kv.set("release:last-at", "");
    expect(await service.run()).toEqual({ kind: "released", tag: "v0.4.1" });
    const changelog = git(t.remote, "show", "main:CHANGELOG.md");
    expect(changelog.indexOf("## [0.4.1]")).toBeLessThan(changelog.indexOf("## [0.4.0]"));
    expect(changelog.indexOf("## [0.4.0]")).toBeLessThan(changelog.indexOf("## [0.3.5]"));
  });

  it.each([
    ["rolled back", (t: ReturnType<typeof setup>) => t.health.blocked.push("v0.3.5")],
    ["a rescue ran", (_t: ReturnType<typeof setup>, s: ReleaseService) => s.strike("a rescue was merged")],
    ["a boot failed", (t: ReturnType<typeof setup>) => t.health.bootFailed.push("v0.3.5")],
    ["main was red", (t: ReturnType<typeof setup>) => (t.health.mainRed = true)],
  ])("does not promote a daily when %s within the window", async (_name, disprove) => {
    const t = setup();
    const service = await running(t);
    later(t, 10);
    disprove(t, service);
    service.maybeRelease();
    await service.settled();
    t.health.mainRed = false;
    later(t, 100);
    service.maybeRelease();
    await service.settled();
    expect(t.host.releases.has("v0.4.0")).toBe(false);
    expect(t.events).toEqual([]);
    expect(service.window()?.strike).toBeTruthy();
  });

  it("undoes a promotion from the digest while no newer release exists", async () => {
    const t = setup();
    const service = await running(t);
    later(t, 96);
    service.maybeRelease();
    await service.settled();
    expect(await service.demote("v0.4.0")).toContain("v0.4.0 removed");
    expect(await t.host.tagCommit("", "v0.4.0")).toBeNull();
    expect(t.host.releases.has("v0.4.0")).toBe(false);
    later(t, 96);
    service.maybeRelease();
    await service.settled();
    expect(t.host.releases.has("v0.4.0")).toBe(false);
  });

  it("releases v1.0.0 on the user's command after v0.9.1, and records it in the digest", async () => {
    const t = setup();
    t.commit("feat: a");
    t.tag("v0.9.1");
    t.commit("docs: only docs since");
    expect(await t.release.run()).toEqual({ kind: "nothing" });
    expect(await t.release.requestMajor()).toBe("v1.0.0");
    expect(t.release.due()).toBe(true);
    expect(await t.release.run()).toEqual({ kind: "released", tag: "v1.0.0" });
    expect(t.host.stable.has("v1.0.0")).toBe(true);
    expect(t.release.majorDue()).toBe(false);
    expect(t.events).toEqual([expect.objectContaining({ kind: "major", tag: "v1.0.0" })]);
    t.commit("feat!: next");
    expect(await t.release.run()).toEqual({ kind: "released", tag: "v1.0.1" });
  });
});

/**
 * Puts a fake `git` first on PATH that fails the first fetch made in `cwdName` as a concurrent fetch makes git fail,
 * and runs the real one for everything else. Returns the file that marks the failure and a way to put PATH back.
 */
function lockedFetchOnce(root: string, cwdName: string): { failed: string; restore: () => void } {
  const real = execFileSync("/bin/sh", ["-c", "command -v git"]).toString().trim();
  const bin = join(root, "bin");
  const failed = join(root, "fetch-failed");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
if [ "$1" = fetch ] && [ "$(basename "$PWD")" = "${cwdName}" ] && [ ! -e "${failed}" ]; then
  : > "${failed}"
  echo "error: cannot lock ref 'refs/remotes/origin/main': is at 1111111 but expected 2222222" >&2
  exit 1
fi
exec "${real}" "$@"
`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  return {
    failed,
    restore: () => {
      process.env.PATH = path;
    },
  };
}

describe("a fetch that meets another one", () => {
  it("releases after one 'cannot lock ref', without a notification", async () => {
    const t = setup();
    t.commit("fix: a bug");
    const fake = lockedFetchOnce(t.root, "checkout");
    try {
      t.release.maybeRelease();
      await t.release.settled();
    } finally {
      fake.restore();
    }
    expect(existsSync(fake.failed)).toBe(true);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(t.notes).toEqual([]);
    expect(t.problems).toEqual([]);
  });
});

describe("the patch batch after a release (boros#1350)", () => {
  /** A fix on main that changes `file`, merged by a card or not. */
  const fix = (t: ReturnType<typeof setup>, subject: string, file: string) => {
    git(t.seed, "pull", "-q", "--rebase", "origin", "main");
    writeFileSync(join(t.seed, file), `${subject}\n`);
    git(t.seed, "add", "-A");
    git(t.seed, "commit", "-q", "-m", subject);
    git(t.seed, "push", "-q", "origin", "main");
  };
  const tick = async (release: ReleaseService) => {
    release.maybeRelease();
    await release.settled();
  };
  const at = (t: ReturnType<typeof setup>, h: number, m: number) => {
    t.clock.now = new Date(2026, 11, 9, h, m);
  };

  it("batches a fix merged 37 minutes after a release from its own merge time, and releases it then", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): before the release", "a.md");
    await tick(t.release);
    at(t, 9, 0);
    await tick(t.release);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);

    at(t, 9, 37);
    fix(t, "fix(FIX-2): after the release", "b.md");
    t.release.merged();
    await tick(t.release);
    expect(t.release.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 10, 37), merges: 1 });
    at(t, 10, 36);
    await tick(t.release);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    at(t, 10, 37);
    await tick(t.release);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0", "v0.1.1"]);
    expect(t.host.releases.get("v0.1.1")).toContain("after the release");
    expect(t.problems).toEqual([]);
  });

  it("never shows a batch time earlier than the last release", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): seen long ago", "a.md");
    await tick(t.release);
    expect(t.release.patchBatch()?.applyAt).toEqual(new Date(2026, 11, 9, 9, 0));
    // A release went out at 9:30 without this merge (cut from an older main): it is due right after it.
    t.kv.set("release:last-at", new Date(2026, 11, 9, 9, 30).toISOString());
    at(t, 9, 45);
    expect(t.release.patchBatch()?.applyAt).toEqual(new Date(2026, 11, 9, 9, 30));
  });

  it("keeps the window of a fix first seen before an earlier release finished publishing", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 9, 37) });
    fix(t, "fix(FIX-1): seen at 9:37", "a.md");
    await tick(t.release);
    // An earlier release, already merged without this fix, finished publishing at 9:47.
    t.kv.set("release:last-at", new Date(2026, 11, 9, 9, 47).toISOString());
    at(t, 9, 50);
    expect(t.release.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 10, 37), merges: 1 });
  });

  it("drops a fix it shipped though a restart during its CI saw that fix only after it was prepared", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 17, 58) });
    await tick(t.release);
    at(t, 17, 59);
    fix(t, "fix(FIX-1): merged a minute before the daily", "a.md");
    // The daily release at 18:00 includes the fix without another look at main, and its CI never answers.
    at(t, 18, 0);
    t.host.hold = new Promise<never>(() => {});
    t.release.maybeRelease();
    await until(() => (t.kv.get("release:pending") ?? "") !== "");
    expect(t.release.patchBatch()).toBeNull();

    // The heart restarts at 18:01: its first tick looks at main before it continues the release.
    t.host.hold = null;
    at(t, 18, 1);
    const restarted = t.service();
    await tick(restarted);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(t.host.releases.get("v0.1.0")).toContain("merged a minute before the daily");
    expect(restarted.patchBatch()).toBeNull();
    expect(t.problems).toEqual([]);
  });

  it("drops a fix shipped by a release pull request someone else merged after main moved, across a restart", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): batched", "a.md");
    await tick(t.release);
    // The batch waiting before the restart keeps its due time.
    expect(t.release.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 9, 0), merges: 1 });
    // The batch is due at 9:00: the release is prepared, and its CI never answers.
    at(t, 9, 0);
    t.host.hold = new Promise<never>(() => {});
    t.release.maybeRelease();
    await until(() => (t.kv.get("release:pending") ?? "") !== "");
    // Another fix lands, someone merges the release pull request over it, and a third fix lands after the merge.
    fix(t, "fix(FIX-2): merged before the release pull request", "b.md");
    await t.host.merge("", 1, "chore(release): v0.1.0 (#1)");
    fix(t, "fix(FIX-3): merged after the release", "c.md");
    const after = git(t.seed, "rev-parse", "HEAD");

    // The heart restarts at 9:10: its first tick sees all three on main, then publishes the merged release.
    t.host.hold = null;
    at(t, 9, 10);
    const restarted = t.service();
    await tick(restarted);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(git(t.remote, "rev-parse", "v0.1.0^{commit}")).toBe(t.host.prs[0]?.sha);
    // No look at main since the release: only the fix the tagged commit does not contain is still batched.
    expect(JSON.parse(t.kv.get("release:patch-batch") ?? "{}")).toEqual({
      seen: { [after]: new Date(2026, 11, 9, 9, 10).toISOString() },
    });
    expect(restarted.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 10, 10), merges: 1 });
    expect(t.problems).toEqual([]);
  });

  it("drops the batch a release covered when it finishes, though its due time passed while it ran", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): batched", "a.md");
    await tick(t.release);
    expect(t.release.patchBatch()?.applyAt).toEqual(new Date(2026, 11, 9, 9, 0));
    at(t, 8, 30);
    t.release.patchDue();
    // The release's CI runs past the batch's due time.
    t.host.duringPrChecks = () => at(t, 9, 30);
    t.release.maybeRelease();
    await t.release.settled();
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(t.release.patchBatch()).toBeNull();
    expect(t.release.due()).toBe(false);
  });

  it("has no batch after a release that covered every batched merge when no fix follows", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): first", "a.md");
    fix(t, "perf(FIX-2): second", "b.md");
    await tick(t.release);
    expect(t.release.patchBatch()?.merges).toBe(2);
    at(t, 9, 0);
    await tick(t.release);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(t.release.patchBatch()).toBeNull();
    fix(t, "docs: a page", "c.md");
    at(t, 12, 0);
    t.release.merged();
    await tick(t.release);
    expect(t.release.patchBatch()).toBeNull();
    expect(t.host.prs).toHaveLength(1);
  });

  it("keeps a pending batch and its due time across a restart, and drops it after the release that covers it", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): batched", "a.md");
    await tick(t.release);
    const restarted = t.service();
    expect(restarted.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 9, 0), merges: 1 });
    at(t, 8, 59);
    await tick(restarted);
    expect(t.host.prs).toEqual([]);
    expect(restarted.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 9, 0), merges: 1 });
    at(t, 9, 0);
    await tick(restarted);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(restarted.patchBatch()).toBeNull();
    expect(t.service().patchBatch()).toBeNull();
  });
});

describe("Update now: the batched patch release goes out early (boros#1390)", () => {
  const fix = (t: ReturnType<typeof setup>, subject: string, file: string) => {
    git(t.seed, "pull", "-q", "--rebase", "origin", "main");
    writeFileSync(join(t.seed, file), `${subject}\n`);
    git(t.seed, "add", "-A");
    git(t.seed, "commit", "-q", "-m", subject);
    git(t.seed, "push", "-q", "origin", "main");
  };
  const tick = async (t: ReturnType<typeof setup>) => {
    t.release.maybeRelease();
    await t.release.settled();
  };

  it("releases a batch whose window is still open at once, through main's CI and the release pull request", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix: batched", "a.md");
    await tick(t);
    expect(t.release.patchBatch()?.applyAt).toEqual(new Date(2026, 11, 9, 9, 0));
    expect(t.release.due()).toBe(false);
    expect(t.release.releaseNow()).toBe("requested");
    expect(t.release.due()).toBe(true);
    expect(t.release.nowRequested()).toBe(true);
    await tick(t);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    expect(t.host.prChecksAsked).toBeGreaterThan(0);
    expect(t.release.patchBatch()).toBeNull();
    expect(t.release.nowRequested()).toBe(false);
  });

  it("still waits for main's CI when asked now", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix: batched", "a.md");
    await tick(t);
    t.host.main = "pending";
    t.release.releaseNow();
    await tick(t);
    expect(t.host.prs).toEqual([]);
    expect(t.release.batchWait()).toEqual({ reason: "main_ci", until: new Date(2026, 11, 9, 8, 1) });
  });

  it("opens no other release on a second request", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix: batched", "a.md");
    await tick(t);
    expect(t.release.releaseNow()).toBe("requested");
    t.host.hold = new Promise<never>(() => {});
    t.release.maybeRelease();
    await until(() => !!t.kv.get("release:pending"));
    expect(t.release.releaseNow()).toBe("already");
    t.release.maybeRelease();
    expect(t.host.prs).toHaveLength(1);
    expect(t.release.batchWait()).toEqual({ reason: "in_progress" });
  });

  it("answers that nothing is batched and starts nothing", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    await tick(t);
    expect(t.release.releaseNow()).toBe("nothing");
    expect(t.release.due()).toBe(false);
    await tick(t);
    expect(t.host.prs).toEqual([]);
  });

  it("tags nothing when the release pull request's CI fails after Update now", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix: batched", "a.md");
    await tick(t);
    t.host.pr = "failure";
    expect(t.release.releaseNow()).toBe("requested");
    await tick(t);
    expect(t.host.prs).toHaveLength(1);
    expect(t.host.prs[0]?.state).toBe("closed");
    expect(t.host.releases.size).toBe(0);
    expect(t.host.tagsCreated).toBe(0);
  });

  it("never releases a fix merged after the request early, across a restart and an outside merge", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): batched", "a.md");
    await tick(t);
    // The batch's window closed: its release pull request is prepared, and its CI never answers.
    t.clock.now = new Date(2026, 11, 9, 9, 0);
    t.host.hold = new Promise<never>(() => {});
    t.release.maybeRelease();
    await until(() => (t.kv.get("release:pending") ?? "") !== "");
    // The user asks for the visible batch while its release runs; someone merges that pull request, then a fix lands.
    t.clock.now = new Date(2026, 11, 9, 9, 5);
    expect(t.release.releaseNow()).toBe("requested");
    await t.host.merge("", 1, "chore(release): v0.1.0 (#1)");
    fix(t, "fix(FIX-2): merged after the release", "b.md");

    // The heart restarts: its first tick sees the later fix, then publishes the merged release.
    t.host.hold = null;
    t.clock.now = new Date(2026, 11, 9, 9, 10);
    const restarted = t.service();
    restarted.maybeRelease();
    await restarted.settled();
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
    // The request is answered: the later fix waits for its own window.
    expect(restarted.nowRequested()).toBe(false);
    expect(restarted.due()).toBe(false);
    expect(restarted.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 10, 10), merges: 1 });
    restarted.maybeRelease();
    await restarted.settled();
    expect(t.host.prs).toHaveLength(1);
  });

  it("says a failed step's retry, not a release in progress, while its pull request stays recorded", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix: batched", "a.md");
    await tick(t);
    const pullRequestState = t.host.pullRequestState.bind(t.host);
    t.host.pullRequestState = async () => {
      throw new Error("GitHub is down");
    };
    expect(t.release.releaseNow()).toBe("requested");
    await tick(t);
    expect(t.kv.get("release:pending")).toBeTruthy();
    expect(t.release.batchWait()).toEqual({ reason: "retry", until: new Date(2026, 11, 9, 8, 1) });
    t.host.pullRequestState = pullRequestState;
  });

  it("answers that nothing is batched for an urgent patch due at once", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    t.release.patchDue();
    expect(t.release.patchBatch()).toBeNull();
    expect(t.release.releaseNow()).toBe("nothing");
  });

  it("answers that nothing is batched when the look at main found only an urgent change", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    // main's CI is not green yet: the urgent patch is due at once, and waits for it.
    t.host.main = "pending";
    mkdirSync(join(t.seed, "apps/heart/src/update"), { recursive: true });
    fix(t, "fix: the updater", "apps/heart/src/update/updater.ts");
    await tick(t);
    expect(t.kv.get("release:patch-due")).toBeTruthy();
    expect(t.kv.get("release:patch-batch")).toBeTruthy();
    expect(t.release.patchBatch()).toBeNull();
    expect(t.release.releaseNow()).toBe("nothing");
    expect(t.kv.get("release:batch-now") ?? "").toBe("");
    expect(t.release.nowRequested()).toBe(false);
  });

  it("never releases a later fix early when someone else released the requested one since the last look at main", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): batched", "a.md");
    await tick(t);
    expect(t.release.releaseNow()).toBe("requested");
    // Before the next tick, and with no look at main due, someone else tags the requested fix and another one lands.
    t.tag("v0.1.0");
    fix(t, "fix(FIX-2): merged after the outside release", "b.md");
    await tick(t);
    // The request is answered by the outside release: no release pull request is opened for the later fix.
    expect(t.host.prs).toEqual([]);
    expect(t.release.nowRequested()).toBe(false);
    expect(t.kv.get("release:retry-at") ?? "").toBe("");
    // The next tick looks at main: the later fix waits for its own window.
    await tick(t);
    expect(t.release.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 9, 0), merges: 1 });
    expect(t.release.due()).toBe(false);
    expect(t.release.releaseNow()).toBe("requested");
    await tick(t);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.1"]);
  });

  it("refuses a late tap for a batch that was replaced, and leaves the new batch's window intact", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): batched", "a.md");
    await tick(t);
    // The board shows batch A; before the tap lands, someone else releases it and another fix starts batch B.
    const shown = t.release.batchId();
    expect(shown).toMatch(/^[0-9a-f]{40}$/);
    t.tag("v0.1.0");
    fix(t, "fix(FIX-2): merged after the outside release", "b.md");
    t.release.merged();
    await tick(t);
    const window = t.release.patchBatch();
    expect(window?.merges).toBe(1);
    expect(t.release.batchId()).not.toBe(shown);
    expect(t.release.releaseNow(shown ?? "")).toBe("changed");
    expect(t.release.nowRequested()).toBe(false);
    expect(t.release.due()).toBe(false);
    expect(t.kv.get("release:batch-now") ?? "").toBe("");
    await tick(t);
    expect(t.host.prs).toEqual([]);
    expect(t.release.patchBatch()).toEqual(window);
  });

  it("keeps the batch's identity when a merge joins it, so the tap still releases it", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): batched", "a.md");
    await tick(t);
    const shown = t.release.batchId();
    t.clock.now = new Date(2026, 11, 9, 8, 10);
    fix(t, "fix(FIX-2): joins the batch", "b.md");
    t.release.merged();
    await tick(t);
    expect(t.release.patchBatch()?.merges).toBe(2);
    expect(t.release.batchId()).toBe(shown);
    expect(t.release.releaseNow(shown ?? "")).toBe("requested");
    await tick(t);
    expect([...t.host.releases.keys()]).toEqual(["v0.1.0"]);
  });

  it("opens no release for a request answered from outside, even past the stale batch's window", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix(FIX-1): batched", "a.md");
    await tick(t);
    // The window closed while main's CI was not green: the release waits, and the user asks for it now.
    t.host.main = "pending";
    t.clock.now = new Date(2026, 11, 9, 9, 0);
    await tick(t);
    expect(t.release.batchWait()?.reason).toBe("main_ci");
    expect(t.release.releaseNow()).toBe("requested");
    t.tag("v0.1.0");
    fix(t, "fix(FIX-2): merged after the outside release", "b.md");
    t.host.main = "success";
    await tick(t);
    expect(t.host.prs).toEqual([]);
    expect(t.release.nowRequested()).toBe(false);
    await tick(t);
    expect(t.host.prs).toEqual([]);
    expect(t.release.patchBatch()).toEqual({ applyAt: new Date(2026, 11, 9, 10, 0), merges: 1 });
  });

  it("says why a batch past its window has not gone out: a retry after a failed step", async () => {
    const t = setup({ now: new Date(2026, 11, 9, 8, 0) });
    fix(t, "fix: batched", "a.md");
    await tick(t);
    expect(t.release.batchWait()).toBeNull();
    t.clock.now = new Date(2026, 11, 9, 9, 0);
    expect(t.release.batchWait()).toEqual({ reason: "starting" });
    t.host.pr = "failure";
    await tick(t);
    expect(t.release.batchWait()).toEqual({ reason: "retry", until: new Date(2026, 11, 9, 9, 1) });
  });
});
