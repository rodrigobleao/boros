import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function expandHome(p: string): string {
  return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/** Card status files for heads (ADR 0012), one folder per project, inside the state folder. */
export function statusIn(home: string): string {
  return join(home, "status");
}

/** Package caches of sandboxed executors, one folder per project, inside the state folder. */
export function storesIn(home: string): string {
  return join(home, "stores");
}

/** Where everything lives. All overridable by environment for tests and unusual setups. */
export function borosPaths(env: NodeJS.ProcessEnv = process.env) {
  const repo = resolve(env.BOROS_REPO_DIR ?? join(import.meta.dirname, "../../.."));
  const home = expandHome(env.BOROS_HOME ?? "~/.boros");
  const devRoot = expandHome(env.BOROS_DEV_ROOT ?? "~/Dev");
  const settingsRepo = expandHome(env.BOROS_SETTINGS_DIR ?? join(devRoot, "boros-settings"));
  return {
    /** The boros repository (the tool). */
    repo,
    brain: join(repo, "brain"),
    uiDist: join(repo, "apps/ui/dist"),
    /** Machine-local state: never synced. */
    home,
    db: join(home, "state.db"),
    transcripts: join(home, "transcripts"),
    mounts: join(home, "mounts"),
    worktrees: join(home, "worktrees"),
    /** Read-only checkouts of reference implementations (strike, milk), pinned by commit. */
    references: join(home, "references"),
    logs: join(home, "logs"),
    stores: storesIn(home),
    status: statusIn(home),
    vapid: join(home, "vapid.json"),
    /** Token of the local `boros` CLI (ADR 0022), readable only by its owner. */
    cliToken: join(home, "cli-token"),
    /** The boros-settings repository (synced, private). */
    settingsRepo,
    /** The boros-prey repository: skills, guidelines, processes and recipes recommended to projects. */
    prey: expandHome(env.BOROS_PREY_DIR ?? join(devRoot, "boros-prey")),
    projectsFile: join(settingsRepo, "projects.yaml"),
  };
}

export type BorosPaths = ReturnType<typeof borosPaths>;
