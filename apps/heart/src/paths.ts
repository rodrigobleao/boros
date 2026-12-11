import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { configFile, readConfig } from "./config/config";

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

/** Default data folder, when neither BOROS_HOME nor the config file sets one. */
export const DEFAULT_DATA_DIR = "~/.boros";
/** Default projects folder, when neither BOROS_DEV_ROOT nor the config file sets one. */
export const DEFAULT_DEV_ROOT = "~/Dev";

/** Where launchd writes the heart's output (heart.log, heart.err.log): outside the data folder and its volume. */
export function heartLogsDir(): string {
  return join(homedir(), "Library/Logs/boros");
}

/** Where the data folder's location came from. */
export type HomeSource = "env" | "plist" | "config" | "default";

/**
 * The data folder and where it came from: BOROS_HOME, then the BOROS_HOME of an older install's heart plist
 * (`plistHome`), then the config file, then the default.
 */
export function dataDir(env: NodeJS.ProcessEnv, plistHome?: string): { home: string; source: HomeSource } {
  const from = (value: string, source: HomeSource) => ({ home: expandHome(value), source });
  if (env.BOROS_HOME !== undefined) return from(env.BOROS_HOME, "env");
  if (plistHome !== undefined) return from(plistHome, "plist");
  const configured = readConfig(configFile(env)).dataDir;
  return configured === undefined ? from(DEFAULT_DATA_DIR, "default") : from(configured, "config");
}

/**
 * Where everything lives. The data and projects folders come from a BOROS_* variable, else the config file
 * (~/.config/boros/config.yaml, written by `boros install`), else the defaults. An invalid config file throws.
 */
export function borosPaths(env: NodeJS.ProcessEnv = process.env): BorosPaths {
  const paths = resolvePaths(env);
  if (env === process.env) processPathsCache ??= paths;
  return paths;
}

function resolvePaths(env: NodeJS.ProcessEnv) {
  const config = configFile(env);
  const chosen = readConfig(config);
  const repo = resolve(env.BOROS_REPO_DIR ?? join(import.meta.dirname, "../../.."));
  const { home } = dataDir(env);
  const devRoot = expandHome(env.BOROS_DEV_ROOT ?? chosen.devRoot ?? DEFAULT_DEV_ROOT);
  const settingsRepo = expandHome(env.BOROS_SETTINGS_DIR ?? join(devRoot, "boros-settings"));
  return {
    /** The machine's config file (data and projects folders). */
    config,
    /** The boros repository (the tool). */
    repo,
    brain: join(repo, "brain"),
    /** The checkout the heart runs releases from (ADR 0042): never a place to work in. */
    release: join(home, "release"),
    uiDist: join(repo, "apps/ui/dist"),
    /** Machine-local state: never synced. */
    home,
    db: join(home, "state.db"),
    transcripts: join(home, "transcripts"),
    mounts: join(home, "mounts"),
    worktrees: join(home, "worktrees"),
    /** Read-only checkouts of reference implementations (strike, milk), pinned by commit. */
    references: join(home, "references"),
    /** Logs boros writes itself (isolation tests); the heart's own output goes to heartLogs. */
    logs: join(home, "logs"),
    heartLogs: heartLogsDir(),
    /** The projects folder. */
    devRoot,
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

export type BorosPaths = ReturnType<typeof resolvePaths>;

let processPathsCache: BorosPaths | null = null;

/**
 * This process's paths, resolved once: the first borosPaths() of the process's own environment (the heart's boot),
 * or the first call here. Later edits of the config file need a restart, exactly like the heart's other paths, so
 * what sessions are denied never drifts from what the heart uses, and an invalid edit cannot break running code.
 */
export function processPaths(): BorosPaths {
  processPathsCache ??= borosPaths();
  return processPathsCache;
}
