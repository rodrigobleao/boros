import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  /** The BOROS checkout the heart runs from. */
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
  /** Installs dependencies when the lockfile changed. Tests replace it. */
  install?: (repoDir: string) => Promise<{ ok: boolean; output: string }>;
}

/**
 * BOROS updates itself after its own merges (ADR 0014): when nothing is running it fast-forwards its checkout,
 * installs dependencies if they changed, proves the new code loads, and restarts. If the new version cannot load,
 * it stays on the old one; if it cannot stay up after the restart, the deploy guard rolls back.
 */
export class Updater {
  private pending = false;
  private updating = false;

  constructor(private readonly d: UpdaterDeps) {}

  /** A card or rescue was merged: update if it was BOROS's own repository. */
  merged(project: Project): void {
    if (project.slug !== BOROS_SLUG) return;
    if (!project.repos.some((r) => resolve(r.path) === resolve(this.d.repoDir))) return;
    this.pending = true;
  }

  isPending(): boolean {
    return this.pending;
  }

  /** Called on every tick: updates once nothing would be interrupted. Returns what happened. */
  async maybeUpdate(): Promise<"idle" | "waiting" | "current" | "restarting" | "failed"> {
    if (!this.pending || this.updating) return "idle";
    if (this.d.busy()) return "waiting";
    this.updating = true;
    this.pending = false;
    try {
      return await this.update();
    } finally {
      this.updating = false;
    }
  }

  private async update(): Promise<"current" | "restarting" | "failed"> {
    const git = new Git(this.d.repoDir);
    const fail = (why: string) => {
      this.d.notify("heart.problem", "BOROS did not update itself", why.slice(0, 300));
      return "failed" as const;
    };
    const main = await git.defaultBranch();
    const branch = (await git.run("branch", "--show-current")).trim();
    if (branch !== main)
      return fail(`its checkout ${this.d.repoDir} is on ${branch || "a detached HEAD"}, not ${main}`);
    if (!(await git.isClean())) return fail(`its checkout ${this.d.repoDir} has local changes`);

    const from = await git.head();
    const remote = (await git.tryRun("remote", "get-url", "origin")).ok;
    if (remote) {
      const fetched = await git.tryRun("fetch", "origin", main);
      if (!fetched.ok) return fail(`git fetch failed: ${fetched.out}`);
    }
    const to = await git.run("rev-parse", remote ? `origin/${main}` : main);
    if (to === from) return "current";
    // A version that was rolled back is not tried again: the checkout stays where it is until a newer commit.
    if (this.d.kvGet("update.blocked") === to) return "current";
    const ff = await git.tryRun("merge", "--ff-only", to);
    if (!ff.ok) return fail(`its checkout cannot fast-forward to ${to.slice(0, 7)}: ${ff.out}`);

    const changed = await git.run("diff", "--name-only", from, to);
    const depsChanged = changed.split("\n").some((f) => f === "pnpm-lock.yaml" || f.endsWith("package.json"));
    const install = this.d.install ?? pnpmInstall;
    const smoke = this.d.smoke ?? smokeTest;
    const rollback = async (why: string) => {
      await git.run("reset", "--hard", from);
      if (depsChanged) await install(this.d.repoDir);
      this.d.kvSet("update.blocked", to);
      return fail(`${why}. It stays on ${from.slice(0, 7)}; ${to.slice(0, 7)} is not retried.`);
    };
    if (depsChanged) {
      const r = await install(this.d.repoDir);
      if (!r.ok) return rollback(`pnpm install failed for ${to.slice(0, 7)}: ${r.output.slice(-200)}`);
    }
    const s = await smoke(this.d.repoDir);
    if (!s.ok) return rollback(`the new heart does not load: ${s.output.slice(-200)}`);

    const record: DeployRecord = { from, to, at: new Date().toISOString(), attempts: 0 };
    writeFileSync(join(this.d.home, DEPLOY_FILE), JSON.stringify(record, null, 2));
    this.d.notify("card.handoff", "BOROS is updating itself", `Restarting on ${to.slice(0, 7)}.`);
    this.d.restart();
    return "restarting";
  }
}

async function pnpmInstall(repoDir: string) {
  const r = await execa("pnpm", ["install", "--frozen-lockfile"], { cwd: repoDir, reject: false, all: true });
  return { ok: r.exitCode === 0, output: r.all ?? "" };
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
