import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BOROS_SLUG, type EventName, type Project } from "@boros/shared";
import { execa } from "execa";
import { Git } from "../git";

/** Written before an update restart; read by the next heart at boot (see deploy-guard.ts). */
export interface DeployRecord {
  from: string;
  to: string;
  at: string;
  /** Boots of the new version that did not reach "healthy" yet. */
  attempts: number;
}

export const DEPLOY_FILE = "deploy.json";
/** A boot that stays up this long is healthy. */
export const HEALTHY_AFTER_MS = 120_000;

/** An update waiting for running work to end; no new card or interview starts meanwhile. */
export interface Drain {
  /** When the update became due (ms). */
  since: number;
  /** When running cards are checkpointed so the restart goes ahead (ms). */
  deadline: number;
}

export interface UpdaterDeps {
  /** The boros checkout the heart runs from. */
  repoDir: string;
  home: string;
  /** Work runs that a restart would interrupt: a card, a rescue, an adoption or a merge. */
  busy: () => boolean;
  /**
   * Work that cannot be checkpointed (a merge, a rescue, an adoption): the restart waits for it even past the drain
   * deadline. Defaults to `busy`, so nothing is ever checkpointed.
   */
  unsafe?: () => boolean;
  /** Keeps the work of every running card so it resumes after the restart; called right before it. */
  checkpoint?: () => Promise<void>;
  /** How long running work may keep the update waiting before it is checkpointed (ms). Defaults to 30 minutes. */
  drainMs?: () => number;
  /** The clock, in ms. Tests replace it. */
  now?: () => number;
  /** How long to wait between looks at unsafe work before the restart. Tests set 0. */
  settleEveryMs?: number;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  kvGet: (key: string) => string | null;
  kvSet: (key: string, value: string) => void;
  /** Ends the process; launchd (KeepAlive) starts the new version. Tests replace it. */
  restart: () => void;
  /** Proves the new code loads before restarting into it. Tests replace it. */
  smoke?: (repoDir: string) => Promise<{ ok: boolean; output: string }>;
  /** Builds what the heart serves (the UI) from the new code. Tests replace it. */
  build?: (repoDir: string) => Promise<{ ok: boolean; output: string }>;
  /** How often to look for a checkout moved by something else than boros. Tests set 0. */
  checkEveryMs?: number;
  /** While the checkout cannot update, how often to fetch origin to see whether it is behind. Tests set 0. */
  fetchEveryMs?: number;
  /** Installs dependencies when the lockfile changed. Tests replace it. */
  install?: (repoDir: string) => Promise<{ ok: boolean; output: string }>;
}

/**
 * boros updates itself after its own merges (ADR 0014): it fast-forwards its checkout, installs dependencies if they
 * changed, proves the new code loads, and restarts. If the new version cannot load, it stays on the old one; if it
 * cannot stay up after the restart, the deploy guard rolls back.
 *
 * Once an update is due it drains: the heart starts no new card or interview (see `holding`), and the update runs
 * as soon as nothing runs. Past the drain deadline, running cards are checkpointed and resume after the restart, so
 * a continuous eat never keeps boros on old code.
 */
export class Updater {
  private pending = false;
  /** The commit something else moved the checkout to, found while work was running. */
  private moved: string | null = null;
  private drainSince: number | null = null;
  private updating = false;
  /** The restart was asked for: nothing new starts in this process any more. */
  private restarting = false;
  /** The commit this heart booted from: the code it runs, whatever the checkout says now. */
  private bootCommit: string | null = null;
  private lastCheck = 0;
  private lastFetch = 0;

  constructor(private readonly d: UpdaterDeps) {}

  /** A card or rescue was merged: update if it was boros's own repository. */
  merged(project: Project): void {
    if (project.slug !== BOROS_SLUG) return;
    if (!project.repos.some((r) => resolve(r.path) === resolve(this.d.repoDir))) return;
    this.pending = true;
  }

  isPending(): boolean {
    return this.pending;
  }

  /** Whether an update is due or under way: the heart starts no new card or interview meanwhile. */
  holding(): boolean {
    return this.pending || this.moved !== null || this.updating || this.restarting;
  }

  /** The drain of an update waiting for running work, or null when none waits. */
  drain(): Drain | null {
    if (this.drainSince === null) return null;
    return { since: this.drainSince, deadline: this.drainSince + this.drainMs() };
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  private drainMs(): number {
    return this.d.drainMs?.() ?? 30 * 60_000;
  }

  /**
   * Called on every tick. After a merge into boros it pulls the new commit; and every `checkEveryMs` it also
   * notices when the checkout moved on its default branch by any other means (a merge with `gh`, a `git pull`),
   * so the running heart never stays behind its own code. Updates only once nothing would be interrupted.
   */
  async maybeUpdate(): Promise<"idle" | "waiting" | "current" | "restarting" | "failed"> {
    if (this.updating) return "idle";
    const git = new Git(this.d.repoDir);
    if (this.bootCommit === null) this.bootCommit = await git.head();
    if (!this.pending && this.moved === null) {
      const now = this.now();
      if (now - this.lastCheck < (this.d.checkEveryMs ?? 60_000)) return "idle";
      this.lastCheck = now;
      this.moved = await this.movedOnMain(git);
      if (!this.moved) {
        await this.warnIfStuck(git);
        return "idle";
      }
    }
    // From here no new work starts (holding); running work keeps the update waiting until the drain deadline.
    if (this.drainSince === null) this.drainSince = this.now();
    const checkpoint = this.d.busy();
    if (checkpoint && (this.now() < this.drainSince + this.drainMs() || this.unsafe())) return "waiting";
    this.updating = true;
    const moved = this.moved;
    this.pending = false;
    this.moved = null;
    try {
      if (moved === null) return await this.update(git);
      // Something may have moved it again while work drained.
      const to = await this.movedOnMain(git);
      return to ? await this.restartOnto(git, to, to) : "current";
    } finally {
      this.updating = false;
      this.drainSince = null;
    }
  }

  private unsafe(): boolean {
    return (this.d.unsafe ?? this.d.busy)();
  }

  /**
   * Right before the restart: wait for work a restart cannot checkpoint (a merge that started meanwhile), then keep
   * the work of every card still running.
   */
  private async settle(): Promise<void> {
    if (!this.d.busy()) return;
    while (this.unsafe()) await new Promise((r) => setTimeout(r, this.d.settleEveryMs ?? 1_000));
    if (this.d.busy()) await this.d.checkpoint?.();
  }

  /** The checkout's commit when it moved away from the boot commit, on the default branch and clean. */
  private async movedOnMain(git: Git): Promise<string | null> {
    const main = await git.defaultBranch();
    if ((await git.run("branch", "--show-current")).trim() !== main) return null;
    if (!(await git.isClean())) return null;
    const head = await git.head();
    if (head === this.bootCommit || this.d.kvGet("update.blocked") === head) return null;
    return head;
  }

  /**
   * The checkout is off its default branch or has local changes, so the heart cannot follow main. Tell the user
   * once per commit of main it cannot reach (never on every tick), so it never stays behind unnoticed.
   */
  private async warnIfStuck(git: Git): Promise<void> {
    const main = await git.defaultBranch();
    const branch = (await git.run("branch", "--show-current")).trim();
    const clean = await git.isClean();
    if (branch === main && clean) return;
    let target = main;
    if ((await git.tryRun("remote", "get-url", "origin")).ok) {
      if (Date.now() - this.lastFetch >= (this.d.fetchEveryMs ?? 600_000)) {
        this.lastFetch = Date.now();
        await git.tryRun("fetch", "origin", main);
      }
      target = `origin/${main}`;
    }
    const sha = await git.tryRun("rev-parse", target);
    if (!sha.ok || sha.out === this.bootCommit || this.d.kvGet("update.warned") === sha.out) return;
    this.d.kvSet("update.warned", sha.out);
    const why =
      branch === main ? "has local changes" : `is on branch ${branch || "a detached HEAD"}, not ${main}`;
    this.d.notify(
      "heart.problem",
      "boros cannot update itself",
      `Its checkout ${this.d.repoDir} ${why}, so boros cannot update itself: it runs ${this.bootCommit?.slice(0, 7)} while ${main} is at ${sha.out.slice(0, 7)}. Put the checkout back on a clean ${main} and work in a git worktree.`.slice(
        0,
        300,
      ),
    );
  }

  private fail(why: string): "failed" {
    this.d.notify("heart.problem", "boros did not update itself", why.slice(0, 300));
    return "failed";
  }

  private async update(git: Git): Promise<"current" | "restarting" | "failed"> {
    const main = await git.defaultBranch();
    const branch = (await git.run("branch", "--show-current")).trim();
    if (branch !== main)
      return this.fail(`its checkout ${this.d.repoDir} is on ${branch || "a detached HEAD"}, not ${main}`);
    if (!(await git.isClean())) return this.fail(`its checkout ${this.d.repoDir} has local changes`);

    const before = await git.head();
    const blocked = this.d.kvGet("update.blocked");
    if ((await git.tryRun("remote", "get-url", "origin")).ok) {
      const fetched = await git.tryRun("fetch", "origin", main);
      if (!fetched.ok) return this.fail(`git fetch failed: ${fetched.out}`);
      const target = await git.run("rev-parse", `origin/${main}`);
      // A version that was rolled back is not tried again: the checkout stays until a newer commit.
      if (target !== before && target !== blocked) {
        const ff = await git.tryRun("merge", "--ff-only", target);
        if (!ff.ok) return this.fail(`its checkout cannot fast-forward to ${target.slice(0, 7)}: ${ff.out}`);
      }
    }
    const to = await git.head();
    if (to === this.bootCommit || to === blocked) return "current";
    return this.restartOnto(git, to, before);
  }

  /**
   * Prove `to` loads and restart onto it. `before` is where the checkout was before this update moved it: on a
   * failure the checkout goes back there. When something else moved it (before === to), it is left alone.
   */
  private async restartOnto(git: Git, to: string, before: string): Promise<"restarting" | "failed"> {
    const from = this.bootCommit ?? before;
    const changed = await git.run("diff", "--name-only", from, to);
    const depsChanged = changed.split("\n").some((f) => f === "pnpm-lock.yaml" || f.endsWith("package.json"));
    const install = this.d.install ?? pnpmInstall;
    const smoke = this.d.smoke ?? smokeTest;
    const refuse = async (why: string) => {
      if (before !== to) {
        await git.run("reset", "--hard", before);
        if (depsChanged) await install(this.d.repoDir);
      }
      this.d.kvSet("update.blocked", to);
      return this.fail(
        `${why}. boros keeps running ${from.slice(0, 7)}; ${to.slice(0, 7)} is not retried. Start a rescue to fix it.`,
      );
    };
    if (depsChanged) {
      const r = await install(this.d.repoDir);
      if (!r.ok) return refuse(`pnpm install failed for ${to.slice(0, 7)}: ${r.output.slice(-200)}`);
    }
    const s = await smoke(this.d.repoDir);
    if (!s.ok) return refuse(`the new heart does not load: ${s.output.slice(-200)}`);
    // The heart serves the UI from its build: without this the browser keeps the old screens.
    const b = await (this.d.build ?? uiBuilder(this.d.home))(this.d.repoDir);
    if (!b.ok) return refuse(`the UI does not build: ${b.output.slice(-200)}`);

    await this.settle();
    const record: DeployRecord = { from, to, at: new Date().toISOString(), attempts: 0 };
    writeFileSync(join(this.d.home, DEPLOY_FILE), JSON.stringify(record, null, 2));
    this.d.notify("card.handoff", "boros is updating itself", `Restarting on ${to.slice(0, 7)}.`);
    this.restarting = true;
    this.d.restart();
    return "restarting";
  }
}

async function pnpmInstall(repoDir: string) {
  const r = await execa("pnpm", ["install", "--frozen-lockfile"], { cwd: repoDir, reject: false, all: true });
  return { ok: r.exitCode === 0, output: r.all ?? "" };
}

/**
 * Builds the UI into a folder outside the checkout, then swaps it in: a failed build never leaves the heart without
 * screens, and the checkout stays clean (an untracked folder would stop later updates).
 */
function uiBuilder(home: string) {
  return async (repoDir: string) => {
    const next = join(home, "ui-next");
    const r = await execa(
      "pnpm",
      ["--filter", "@boros/ui", "exec", "vite", "build", "--outDir", next, "--emptyOutDir"],
      { cwd: repoDir, reject: false, all: true, timeout: 300_000 },
    );
    if (r.exitCode !== 0) return { ok: false, output: r.all ?? "" };
    const dist = join(repoDir, "apps/ui/dist");
    const previous = join(home, "ui-previous");
    rmSync(previous, { recursive: true, force: true });
    if (existsSync(dist)) renameSync(dist, previous);
    renameSync(next, dist);
    return { ok: true, output: r.all ?? "" };
  };
}

/** Loads every heart module and the settings in a separate process, without starting anything. */
async function smokeTest(repoDir: string) {
  const r = await execa("pnpm", ["--filter", "@boros/heart", "exec", "tsx", "src/update/smoke.ts"], {
    cwd: repoDir,
    reject: false,
    all: true,
    timeout: 120_000,
  });
  return { ok: r.exitCode === 0, output: r.all ?? "" };
}

/** After an update the new heart reports it is healthy, or how it went. */
export function deployRecord(home: string): DeployRecord | null {
  const file = join(home, DEPLOY_FILE);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DeployRecord;
  } catch {
    return null;
  }
}

export function clearDeploy(home: string): void {
  rmSync(join(home, DEPLOY_FILE), { force: true });
}
