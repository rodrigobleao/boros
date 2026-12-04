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

export interface UpdaterDeps {
  /** The boros checkout the heart runs from. */
  repoDir: string;
  home: string;
  /** Nothing may be interrupted by the restart: no running card, rescue or merge. */
  busy: () => boolean;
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
 * boros updates itself after its own merges (ADR 0014): when nothing is running it fast-forwards its checkout,
 * installs dependencies if they changed, proves the new code loads, and restarts. If the new version cannot load,
 * it stays on the old one; if it cannot stay up after the restart, the deploy guard rolls back.
 */
export class Updater {
  private pending = false;
  private updating = false;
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

  /**
   * Called on every tick. After a merge into boros it pulls the new commit; and every `checkEveryMs` it also
   * notices when the checkout moved on its default branch by any other means (a merge with `gh`, a `git pull`),
   * so the running heart never stays behind its own code. Updates only once nothing would be interrupted.
   */
  async maybeUpdate(): Promise<"idle" | "waiting" | "current" | "restarting" | "failed"> {
    if (this.updating) return "idle";
    const git = new Git(this.d.repoDir);
    if (this.bootCommit === null) this.bootCommit = await git.head();
    let moved: string | null = null;
    if (!this.pending) {
      const now = Date.now();
      if (now - this.lastCheck < (this.d.checkEveryMs ?? 60_000)) return "idle";
      this.lastCheck = now;
      moved = await this.movedOnMain(git);
      if (!moved) {
        await this.warnIfStuck(git);
        return "idle";
      }
    }
    if (this.d.busy()) return "waiting";
    this.updating = true;
    this.pending = false;
    try {
      return moved ? await this.restartOnto(git, moved, moved) : await this.update(git);
    } finally {
      this.updating = false;
    }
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

    const record: DeployRecord = { from, to, at: new Date().toISOString(), attempts: 0 };
    writeFileSync(join(this.d.home, DEPLOY_FILE), JSON.stringify(record, null, 2));
    this.d.notify("card.handoff", "boros is updating itself", `Restarting on ${to.slice(0, 7)}.`);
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
