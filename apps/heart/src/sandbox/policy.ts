import { lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Project, type Settings } from "@boros/shared";
import type { PermissionLevel } from "../runtimes/types";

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

/** Paths no agent may ever read. */
export function sensitivePaths(home = homedir()): string[] {
  return [
    join(home, ".ssh"),
    join(home, ".gnupg"),
    join(home, ".aws"),
    join(home, ".config/gh"),
    join(home, ".netrc"),
    join(home, ".npmrc"),
    join(home, "Library/Keychains"),
    // BOROS's own state; worktrees, references and skill mounts under ~/.boros stay readable.
    join(home, ".boros/state.db"),
    join(home, ".boros/state.db-wal"),
    join(home, ".boros/state.db-shm"),
    join(home, ".boros/vapid.json"),
    join(home, ".boros/transcripts"),
    join(home, ".boros/logs"),
    join(home, "Documents"),
    join(home, "Desktop"),
    join(home, "Downloads"),
    join(home, "Pictures"),
  ];
}

/** A folder an executor can write could have been swapped for a link to widen the next session's sandbox. */
function ensureRealDirectory(dir: string): void {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) mkdirSync(dir, { recursive: true });
  else if (!stat.isDirectory())
    throw new Error(`cache dir ${dir} is not a real directory (link or file): delete it and try again`);
}

/** The project's own package caches (settings sandbox.cacheDirs), created if missing. */
function projectCaches(settings: Settings, storesDir: string, project: string) {
  // The slug becomes a folder name: never let it point at another project's caches.
  if (!Project.shape.slug.safeParse(project).success) throw new Error(`invalid project slug: ${project}`);
  const dirs: string[] = [];
  const env: Record<string, string> = {};
  for (const [tool, cache] of Object.entries(settings.sandbox.cacheDirs)) {
    const dir = join(storesDir, project, tool);
    ensureRealDirectory(dir);
    dirs.push(dir);
    for (const name of cache.env) env[name] = dir;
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
  /** Folders this session must not read on top of the sensitive paths (other projects' status files). */
  hiddenDirs?: string[];
  /** Worktree (executor, investigator) or the project's main repository (planner, read-only). */
  workDir: string;
  readDirs: string[];
  extraDomains?: string[];
  extraCommands?: string[];
  allowWebSearch: boolean;
}): SandboxPolicy {
  const { settings, level } = args;
  const domains = new Set<string>([...(RUNTIME_DOMAINS[args.runtime] ?? []), ...(args.extraDomains ?? [])]);
  if (level === "executor") for (const d of settings.sandbox.allowedDomains) domains.add(d);
  const caches =
    level === "executor" && args.project !== null
      ? projectCaches(settings, args.storesDir, args.project)
      : { dirs: [], env: {} };
  return {
    // Planners (heads) and investigators (reviewers) never write: changes reach a repository only through cards.
    writable: level === "executor" ? [args.workDir, ...caches.dirs] : [],
    readable: [args.workDir, ...args.readDirs, ...caches.dirs],
    deniedReads: [...sensitivePaths(), ...(args.hiddenDirs ?? [])],
    allowedDomains: [...domains],
    allowedCommands:
      level === "planner" ? [] : [...settings.sandbox.allowedCommands, ...(args.extraCommands ?? [])],
    allowCommands: level !== "planner",
    env: caches.env,
  };
}
