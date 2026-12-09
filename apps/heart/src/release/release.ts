import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EventName } from "@boros/shared";
import { z } from "zod";
import { Git } from "../git";
import { brainEntries, insertSection, releaseNotes, renderSection } from "./changelog";
import type { CheckState, ReleaseHost } from "./host";
import { bumpOf, type Commit, formatVersion, latestTag, nextVersion, RELEASE_SUBJECT } from "./version";

export const CHANGELOG_FILE = "CHANGELOG.md";
export const BRAIN_CHANGELOG_FILE = "brain/CHANGELOG.md";
/** Unreleased brain changes, one fragment per card (brain/changelog.d/README.md). */
export const BRAIN_FRAGMENTS_DIR = "brain/changelog.d";

/** The repository boros releases: its checkout and its GitHub name. */
export interface ReleaseTarget {
  project: string;
  path: string;
  github: string;
}

export interface ReleaseDeps {
  host: ReleaseHost;
  /** The repository to release, or null while boros's own project is not registered. */
  target: () => ReleaseTarget | null;
  /** Where the release pull request's worktree is made. */
  worktreesDir: string;
  /** The daily release time, local HH:MM. */
  dailyAt: () => string;
  kvGet: (key: string) => string | null;
  kvSet: (key: string, value: string) => void;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  /** A failure of the release code itself (not of CI): reported, and the release is retried later. */
  problem: (e: unknown, where: string) => void;
  /** Merges into the repository one at a time with the cards'. */
  mergeLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  now: () => Date;
  /** How often to look at the release pull request's CI (ms). */
  checksPollMs?: number;
  /** How long the release pull request's CI may take before the release is given up and retried (ms). */
  checksTimeoutMs?: number;
  /** How long to wait before trying again after main was not green, nothing was releasable or a step failed (ms). */
  retryMs?: number;
}

const KEY_LAST = "release:last-at";
const KEY_PATCH = "release:patch-due";
const KEY_RETRY = "release:retry-at";
const KEY_PENDING = "release:pending";

const CHECKS_POLL_MS = 30_000;
const CHECKS_TIMEOUT_MS = 2 * 60 * 60_000;
const RETRY_MS = 10 * 60_000;

/** A release whose pull request is open: kept so a restart continues it. */
const Pending = z.object({
  tag: z.string(),
  branch: z.string(),
  pr: z.number().int(),
  url: z.string(),
  notes: z.string(),
  /** When the release was prepared (ISO): patch requests made after it still need a release. */
  startedAt: z.string(),
  /**
   * The main commit the version and changelog were computed from, and main's name: the pull request merges only
   * while main is still there. Absent on a release prepared before it was recorded: it is prepared again.
   */
  base: z.string().optional(),
  baseBranch: z.string().optional(),
});
type Pending = z.infer<typeof Pending>;

export type ReleaseOutcome =
  | { kind: "released"; tag: string }
  | { kind: "nothing" }
  | { kind: "not_green"; state: CheckState }
  /** main moved while the release pull request waited: it was closed, and the next tick prepares it again. */
  | { kind: "superseded"; tag: string }
  | { kind: "failed"; why: string };

function minutes(hhmm: string): number {
  const [h = "0", m = "0"] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

/**
 * boros's own releases (ADR 0042): once a day after `release.dailyAt`, and at once as a patch release when a rescue
 * or a FIX card merges. A release starts only from a main commit whose checks are all green; its version follows
 * the Conventional Commits since the last `vX.Y.Z` tag. A `chore(release)` pull request adds the section to
 * CHANGELOG.md and merges after green CI; then the merge commit is tagged and a GitHub release published. A failure
 * is notified and the release retried; nothing is tagged.
 */
export class ReleaseService {
  private running: Promise<void> | null = null;

  constructor(private readonly d: ReleaseDeps) {}

  /** A rescue or a FIX card merged into boros: a patch release is due at once. */
  patchDue(): void {
    if (!this.d.kvGet(KEY_PATCH)) this.d.kvSet(KEY_PATCH, this.d.now().toISOString());
    // A patch does not wait for a retry pause meant for the daily release.
    this.d.kvSet(KEY_RETRY, "");
  }

  /** Whether a release is being prepared, waited for or published. */
  isBusy(): boolean {
    return this.running !== null;
  }

  /** The release under way, if any (tests wait for it). */
  settled(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  /** Whether a release is due now: a patch, or the day's release once its time has passed. */
  due(): boolean {
    return !!this.d.kvGet(KEY_PATCH) || this.dailyDue();
  }

  private dailyDue(): boolean {
    const now = this.d.now();
    const at = new Date(now);
    const mins = minutes(this.d.dailyAt());
    at.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    if (now.getTime() < at.getTime()) return false;
    const last = this.d.kvGet(KEY_LAST);
    return !last || new Date(last).getTime() < at.getTime();
  }

  /** Called on each tick: starts a due release, or continues one under way, in the background. */
  maybeRelease(): void {
    if (this.running) return;
    if (!this.d.target()) return;
    const retryAt = Number(this.d.kvGet(KEY_RETRY) || 0);
    if (this.d.now().getTime() < retryAt) return;
    if (!this.pending() && !this.due()) return;
    this.running = this.run()
      .then((outcome) => {
        // A superseded release is prepared again on the next tick, from the new main.
        if (outcome.kind !== "released" && outcome.kind !== "superseded") this.retryLater();
      })
      .catch((e: unknown) => {
        this.retryLater();
        this.d.problem(e, "release");
      })
      .finally(() => {
        this.running = null;
      });
  }

  private retryLater(): void {
    this.d.kvSet(KEY_RETRY, String(this.d.now().getTime() + (this.d.retryMs ?? RETRY_MS)));
  }

  private pending(): Pending | null {
    const raw = this.d.kvGet(KEY_PENDING);
    if (!raw) return null;
    const parsed = Pending.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  }

  /** Prepare and cut a due release, or continue the one under way. */
  async run(): Promise<ReleaseOutcome> {
    const target = this.d.target();
    if (!target) return { kind: "nothing" };
    const pending = this.pending() ?? (await this.prepare(target));
    if (!("pr" in pending)) return pending;
    return this.finish(target, pending);
  }

  /** Open the release pull request from main, when main is green and has releasable commits. */
  private async prepare(target: ReleaseTarget): Promise<Pending | ReleaseOutcome> {
    const startedAt = this.d.now().toISOString();
    const git = new Git(target.path);
    await git.run("fetch", "origin", "--tags");
    const branch = await git.defaultBranch();
    const base = `origin/${branch}`;
    const head = await git.run("rev-parse", base);
    const state = await this.d.host.checks(target.github, head);
    if (state !== "success") return { kind: "not_green", state };

    const tagList = await git.run("tag", "--list", "v*", "--merged", head);
    const last = latestTag(tagList ? tagList.split("\n") : []);
    const commits = await this.commits(git, last ? `${last.tag}..${head}` : head);
    const bump = bumpOf(commits);
    if (!bump) {
      // Nothing to release: a patch request is answered; the daily release looks again later.
      this.d.kvSet(KEY_PATCH, "");
      return { kind: "nothing" };
    }
    const tag = `v${formatVersion(nextVersion(last?.version ?? null, bump))}`;
    const date = startedAt.slice(0, 10);
    const section = renderSection(tag.slice(1), date, commits);
    const brainNow = await git.tryRun("show", `${head}:${BRAIN_CHANGELOG_FILE}`);
    const brainBefore = last ? await git.tryRun("show", `${last.tag}:${BRAIN_CHANGELOG_FILE}`) : null;
    const fragments = await this.brainFragments(git, last?.tag ?? null, head);
    const brain = brainEntries(
      brainBefore?.ok ? brainBefore.out : null,
      brainNow.ok ? brainNow.out : "",
      fragments,
    );
    const notes = releaseNotes(section, brain);

    const releaseBranch = `chore/release-${tag}`;
    const worktree = join(this.d.worktreesDir, target.project, `release-${tag}`);
    await git.addWorktree(worktree, releaseBranch, head);
    try {
      const wt = new Git(worktree);
      const file = join(worktree, CHANGELOG_FILE);
      const current = existsSync(file) ? readFileSync(file, "utf8") : null;
      writeFileSync(file, insertSection(current, section));
      await wt.commitAll(`chore(release): ${tag}`);
      // An earlier attempt may have left the branch on the remote: it is replaced, never merged into.
      await wt.push(releaseBranch, { rewritten: true });
    } finally {
      await git.removeWorktree(worktree);
    }
    const body = `${section}\nboros merges this pull request after green CI, then tags its merge commit ${tag} and publishes the GitHub release.\n`;
    const pr = await this.d.host.openPullRequest(
      target.github,
      releaseBranch,
      branch,
      `chore(release): ${tag}`,
      body,
    );
    const pending: Pending = {
      tag,
      branch: releaseBranch,
      pr: pr.number,
      url: pr.url,
      notes,
      startedAt,
      base: head,
      baseBranch: branch,
    };
    this.d.kvSet(KEY_PENDING, JSON.stringify(pending));
    return pending;
  }

  /**
   * The brain/changelog.d fragments at `head` that are new or changed since the `previous` tag (every one without a
   * tag), in name order: unreleased brain changes are fragments, one per card (HEART-106).
   */
  private async brainFragments(git: Git, previous: string | null, head: string): Promise<string[]> {
    const blobs = async (ref: string): Promise<Map<string, string>> => {
      const listed = await git.tryRun("ls-tree", ref, `${BRAIN_FRAGMENTS_DIR}/`);
      const out = new Map<string, string>();
      if (!listed.ok) return out;
      for (const line of listed.out.split("\n")) {
        const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line.trim());
        if (m?.[1] && m[2]?.endsWith(".md") && !m[2].endsWith("/README.md")) out.set(m[2], m[1]);
      }
      return out;
    };
    const now = await blobs(head);
    const before = previous ? await blobs(previous) : new Map<string, string>();
    const fragments: string[] = [];
    for (const [path, blob] of [...now].sort(([a], [b]) => a.localeCompare(b))) {
      if (before.get(path) === blob) continue;
      const shown = await git.tryRun("cat-file", "blob", blob);
      if (shown.ok) fragments.push(shown.out);
    }
    return fragments;
  }

  /** Commits in `range`, oldest first. */
  private async commits(git: Git, range: string): Promise<Commit[]> {
    const out = await git.run("log", "--reverse", "--format=%H%x1f%s%x1f%b%x1e", range);
    return out
      .split("\x1e")
      .map((r) => r.trim())
      .filter((r) => r.length > 0)
      .map((r) => {
        const [sha = "", subject = "", body = ""] = r.split("\x1f");
        return { sha, subject, body };
      })
      .filter((c) => !RELEASE_SUBJECT.test(c.subject));
  }

  /** Merge the release pull request after green CI, then tag its merge commit and publish the release. */
  private async finish(target: ReleaseTarget, p: Pending): Promise<ReleaseOutcome> {
    const repo = target.github;
    const state = await this.d.host.pullRequestState(repo, p.pr);
    if (state === "closed")
      return this.fail(target, p, `pull request #${p.pr} was closed without merging`, false);
    if (state === "open") {
      const ci = await this.waitForChecks(repo, p.branch);
      if (ci !== "success")
        return this.fail(
          target,
          p,
          ci === "timeout" ? "its CI did not finish in time" : `its CI ended with ${ci}`,
          true,
        );
      const title = `chore(release): ${p.tag} (#${p.pr})`;
      // Under the merge lock, so no card merges between the look at main and the merge.
      const merge = async (): Promise<"merged" | "superseded"> => {
        if (!(await this.mainUnmoved(target, p))) return "superseded";
        await this.d.host.merge(repo, p.pr, title);
        return "merged";
      };
      try {
        const merged = await (this.d.mergeLock ? this.d.mergeLock(merge) : merge());
        if (merged === "superseded") return this.supersede(target, p);
      } catch (e) {
        return this.fail(
          target,
          p,
          `it could not merge: ${e instanceof Error ? e.message : String(e)}`,
          true,
        );
      }
    }
    const sha = await this.d.host.mergeCommit(repo, p.pr);
    if (!(await this.d.host.tagCommit(repo, p.tag))) await this.d.host.createTag(repo, p.tag, sha);
    if (!(await this.d.host.hasRelease(repo, p.tag))) await this.d.host.createRelease(repo, p.tag, p.notes);

    this.d.kvSet(KEY_LAST, this.d.now().toISOString());
    const patch = this.d.kvGet(KEY_PATCH);
    // A patch asked for while this release was prepared waits for the next one.
    if (patch && patch <= p.startedAt) this.d.kvSet(KEY_PATCH, "");
    this.d.kvSet(KEY_PENDING, "");
    this.d.kvSet(KEY_RETRY, "");
    return { kind: "released", tag: p.tag };
  }

  /**
   * Whether main is still at the commit the release was computed from: a card merged meanwhile would be in the tagged
   * commit without being in its changelog or version, and the next release's range would skip it.
   */
  private async mainUnmoved(target: ReleaseTarget, p: Pending): Promise<boolean> {
    if (!p.base || !p.baseBranch) return false;
    const git = new Git(target.path);
    await git.run("fetch", "origin", p.baseBranch);
    return (await git.run("rev-parse", `origin/${p.baseBranch}`)) === p.base;
  }

  /** main moved under the release pull request: it is closed, and the release prepared again from the new main. */
  private async supersede(target: ReleaseTarget, p: Pending): Promise<ReleaseOutcome> {
    await this.d.host
      .closePullRequest(
        target.github,
        p.pr,
        `### boros did not release ${p.tag} from this pull request\n\nmain moved while its CI ran: boros prepares the release again from the new main, so every merged change is in its changelog and version.`,
      )
      .catch((e: unknown) => this.d.problem(e, `closing release pull request #${p.pr}`));
    this.d.kvSet(KEY_PENDING, "");
    return { kind: "superseded", tag: p.tag };
  }

  private async waitForChecks(repo: string, ref: string): Promise<CheckState | "timeout"> {
    const deadline = this.d.now().getTime() + (this.d.checksTimeoutMs ?? CHECKS_TIMEOUT_MS);
    for (;;) {
      const state = await this.d.host.checks(repo, ref);
      // No check yet: CI has not registered the pull request's runs.
      if (state !== "pending" && state !== "none") return state;
      if (this.d.now().getTime() >= deadline) return "timeout";
      await new Promise((resolve) => setTimeout(resolve, this.d.checksPollMs ?? CHECKS_POLL_MS));
    }
  }

  /** The release is given up for now: its pull request closed, the user told why; it is retried later. */
  private async fail(
    target: ReleaseTarget,
    p: Pending,
    why: string,
    close: boolean,
  ): Promise<ReleaseOutcome> {
    if (close)
      await this.d.host
        .closePullRequest(
          target.github,
          p.pr,
          `### boros did not release ${p.tag}\n\nThe release pull request ${why}. Nothing was tagged; boros tries again later.`,
        )
        .catch((e: unknown) => this.d.problem(e, `closing release pull request #${p.pr}`));
    this.d.kvSet(KEY_PENDING, "");
    this.d.notify(
      "heart.problem",
      `Release ${p.tag} not cut`,
      `The release pull request ${why}. Nothing was tagged; boros tries again later.`,
      p.url,
    );
    return { kind: "failed", why };
  }
}
