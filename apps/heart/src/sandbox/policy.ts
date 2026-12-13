import { lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Project, type Settings } from "@boros/shared";
import { type BorosPaths, expandHome, processPaths } from "../paths";
import type { PermissionLevel } from "../runtimes/types";
import { resolveHome } from "../volume/home";

/**
 * One isolation policy for every agent, whatever the vendor (decision 35). Each runtime adapter translates it
 * into its own OS-level sandbox, and `boros doctor` proves it with an isolation test before a runtime may
 * execute cards. Agents never hold GitHub credentials: the heart does every GitHub operation itself.
 */
export interface SandboxPolicy {
  writable: string[];
  readable: string[];
  deniedReads: string[];
  allowedDomains: string[];
  allowedCommands: string[];
  allowCommands: boolean;
  /** Environment variables the runtime adapter must pass to the agent. */
  env: Record<string, string>;
}

export const RUNTIME_DOMAINS: Record<string, string[]> = {
  claude: ["api.anthropic.com", "claude.ai", "statsig.anthropic.com"],
  codex: ["api.openai.com", "chatgpt.com", "auth.openai.com"],
  fake: [],
};

/** boros's own files no agent may read, wherever the config puts them. */
export type StatePaths = Pick<BorosPaths, "db" | "vapid" | "cliToken" | "transcripts" | "logs" | "heartLogs">;

/**
 * The real location of `path` (sandboxes match resolved paths), and the path as given when it differs: a data or
 * projects folder reached through a symbolic link must be covered under both names.
 */
export function realPaths(path: string): string[] {
  const real = resolveHome(path);
  return real === path ? [real] : [real, path];
}

function unique(paths: string[]): string[] {
  return [...new Set(paths.flatMap(realPaths))];
}

/** Paths no agent may ever read. */
export function sensitivePaths(state: StatePaths = processPaths(), home = homedir()): string[] {
  return unique([
    join(home, ".ssh"),
    join(home, ".gnupg"),
    join(home, ".aws"),
    join(home, ".config/gh"),
    join(home, ".netrc"),
    join(home, ".npmrc"),
    join(home, "Library/Keychains"),
    // boros's own state; worktrees, references and skill mounts in the data folder stay readable.
    state.db,
    `${state.db}-wal`,
    `${state.db}-shm`,
    // The watchdog's full copies of state.db (apps/watchdog/src/backup.ts) hold the same data.
    join(dirname(state.db), "backups"),
    state.vapid,
    // Controls the heart (ADR 0022): an agent holding it could start cards and write to the heads.
    state.cliToken,
    state.transcripts,
    state.logs,
    state.heartLogs,
    join(home, "Documents"),
    join(home, "Desktop"),
    join(home, "Downloads"),
    join(home, "Pictures"),
  ]);
}

/**
 * The eval suite's repository (ADR 0034): no session may read its hidden tests or change its cases. Reads are
 * allowed by default, so it is denied explicitly, as configured and resolved (sandboxes match resolved paths).
 */
export function evalsPaths(settings: Settings): string[] {
  const dir = expandHome(settings.evals.dir);
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // Not created yet: the configured path is the one to deny.
  }
  return real === dir ? [dir] : [dir, real];
}

function isWithin(path: string, dir: string): boolean {
  const rel = relative(dir, resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** A folder an executor can write could have been swapped for a link to widen the next session's sandbox. */
function ensureRealDirectory(dir: string): void {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) mkdirSync(dir, { recursive: true });
  else if (!stat.isDirectory())
    throw new Error(`cache dir ${dir} is not a real directory (link or file): delete it and try again`);
}

/**
 * A lock folder shared by every project and by the user's own tools, outside any sandbox. A fang could plant a
 * link in it to make a later unsandboxed run write elsewhere, so links are removed before every session.
 */
function ensureLockDir(dir: string): void {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) mkdirSync(dir, { recursive: true, mode: 0o700 });
  else if (!stat.isDirectory())
    throw new Error(`lock dir ${dir} is not a real directory (link or file): delete it and try again`);
  const sweep = (d: string, depth: number) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isSymbolicLink()) unlinkSync(p);
      else if (e.isDirectory() && depth > 0) sweep(p, depth - 1);
    }
  };
  sweep(dir, 3);
}

/** Where /tmp really is (/private/tmp on macOS): sandboxes match resolved paths. */
function tmpRoot(): string {
  try {
    return realpathSync("/tmp");
  } catch {
    return "/tmp";
  }
}

/** The project's own package caches (settings sandbox.cacheDirs), created if missing, and the tools' lock dirs. */
function projectCaches(settings: Settings, storesDir: string, project: string, lockRoot: string) {
  // The slug becomes a folder name: never let it point at another project's caches.
  if (!Project.shape.slug.safeParse(project).success) throw new Error(`invalid project slug: ${project}`);
  const dirs: string[] = [];
  const env: Record<string, string> = {};
  for (const [tool, cache] of Object.entries(settings.sandbox.cacheDirs)) {
    const dir = join(storesDir, project, tool);
    ensureRealDirectory(dir);
    dirs.push(dir);
    for (const name of cache.env) env[name] = dir;
    for (const lock of cache.locks ?? []) {
      const path = join(
        lockRoot,
        lock.slice("/tmp/".length).replace("{uid}", String(process.getuid?.() ?? 0)),
      );
      ensureLockDir(path);
      dirs.push(path);
    }
  }
  return { dirs, env };
}

export function buildPolicy(args: {
  settings: Settings;
  runtime: string;
  level: PermissionLevel;
  /** Project slug, or null for sessions outside a project. */
  project: string | null;
  /** Root of the per-project package caches (~/.boros/stores). */
  storesDir: string;
  /** boros's own files to hide; this process's (processPaths, resolved once at boot) otherwise. */
  state?: StatePaths;
  /** Where the tools' /tmp lock folders go (tests); the real /tmp otherwise. */
  lockRoot?: string;
  /** Folders this session must not read on top of the sensitive paths (other projects' status files). */
  hiddenDirs?: string[];
  /** Worktree (executor, investigator) or the project's main repository (planner, read-only). */
  workDir: string;
  readDirs: string[];
  extraDomains?: string[];
  extraCommands?: string[];
  allowWebSearch: boolean;
  /**
   * The session's own temporary folder (~/.boros/tmp/<session-id>, principle 9): TMPDIR and the tools' temp variables
   * point there, an executor may write it, and it is removed when the session ends.
   */
  tempDir?: string;
}): SandboxPolicy {
  const { settings, level } = args;
  const domains = new Set<string>([...(RUNTIME_DOMAINS[args.runtime] ?? []), ...(args.extraDomains ?? [])]);
  if (level === "executor") for (const d of settings.sandbox.allowedDomains) domains.add(d);
  const caches =
    level === "executor" && args.project !== null
      ? projectCaches(settings, args.storesDir, args.project, args.lockRoot ?? tmpRoot())
      : { dirs: [], env: {} };
  const temp = args.tempDir ? sessionTemp(args.tempDir) : null;
  // Read-only sessions get the variables but no writable path: the runtime itself lets an agent write its own temp
  // folder (Claude Code allows CLAUDE_CODE_TMPDIR), and the policy's writable list stays the repositories' only.
  const tempDirs = temp && level === "executor" ? [temp] : [];
  const evals = evalsPaths(settings);
  for (const dir of [args.workDir, ...args.readDirs, ...tempDirs]) {
    if (evals.some((e) => isWithin(dir, e)))
      throw new Error(`no session may read or write the eval suite (${dir} is inside ${evals[0]})`);
  }
  return {
    // Planners (heads) and investigators (reviewers) never write: changes reach a repository only through cards.
    writable: level === "executor" ? unique([args.workDir, ...caches.dirs, ...tempDirs]) : [],
    readable: unique([args.workDir, ...args.readDirs, ...caches.dirs, ...tempDirs]),
    deniedReads: unique([...sensitivePaths(args.state), ...evalsPaths(settings), ...(args.hiddenDirs ?? [])]),
    allowedDomains: [...domains],
    allowedCommands:
      level === "planner" ? [] : [...settings.sandbox.allowedCommands, ...(args.extraCommands ?? [])],
    allowCommands: level !== "planner",
    env: { ...caches.env, ...(temp ? tempEnv(temp) : {}) },
  };
}

/**
 * Variables tools read for their temporary folder: TMPDIR for POSIX tools, TMP and TEMP for others, and the agent
 * runtime's own (Claude Code puts its sandbox's TMPDIR under CLAUDE_CODE_TMPDIR).
 */
export const TEMP_VARIABLES = ["TMPDIR", "TMP", "TEMP", "CLAUDE_CODE_TMPDIR"] as const;

function tempEnv(dir: string): Record<string, string> {
  return Object.fromEntries(TEMP_VARIABLES.map((name) => [name, dir]));
}

/** The session's temporary folder, created private and resolved (sandboxes match resolved paths). */
function sessionTemp(dir: string): string {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) mkdirSync(dir, { recursive: true, mode: 0o700 });
  else if (!stat.isDirectory())
    throw new Error(
      `session temp dir ${dir} is not a real directory (link or file): delete it and try again`,
    );
  return realpathSync(dir);
}

/** A path as a Seatbelt string literal; a path with a control character is refused rather than escaped. */
function seatbeltPath(path: string): string {
  if (/\p{Cc}/u.test(path))
    throw new Error(`path with a control character cannot be sandboxed: ${JSON.stringify(path)}`);
  return `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Device files any command writes (its output, /dev/null, terminals). */
const SEATBELT_DEVICES = [
  "/dev/null",
  "/dev/zero",
  "/dev/stdout",
  "/dev/stderr",
  "/dev/tty",
  "/dev/dtracehelper",
];

/**
 * A macOS Seatbelt profile (`sandbox-exec -p`) for a command the heart runs on an agent's work, such as an eval
 * attempt's checks (ADR 0034): writes only to the policy's writable folders, no read of its denied paths. Network
 * stays open: Seatbelt cannot filter by domain, and package installs need their registries.
 */
export function seatbeltProfile(policy: SandboxPolicy): string {
  const list = (paths: string[], kind: "subpath" | "literal") =>
    paths.map((p) => `(${kind} ${seatbeltPath(p)})`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${list(SEATBELT_DEVICES, "literal")} (subpath "/dev/fd")${
      policy.writable.length > 0 ? ` ${list(policy.writable, "subpath")}` : ""
    })`,
    ...(policy.deniedReads.length > 0
      ? [`(deny file-read* file-write* ${list(policy.deniedReads, "subpath")})`]
      : []),
  ].join("\n");
}
