import { homedir } from "node:os";
import { join } from "node:path";
import type { Settings } from "@boros/shared";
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

export function buildPolicy(args: {
  settings: Settings;
  runtime: string;
  level: PermissionLevel;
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
  return {
    // Planners (heads) and investigators (reviewers) never write: changes reach a repository only through cards.
    writable: level === "executor" ? [args.workDir] : [],
    readable: [args.workDir, ...args.readDirs],
    deniedReads: sensitivePaths(),
    allowedDomains: [...domains],
    allowedCommands:
      level === "planner" ? [] : [...settings.sandbox.allowedCommands, ...(args.extraCommands ?? [])],
    allowCommands: level !== "planner",
  };
}
