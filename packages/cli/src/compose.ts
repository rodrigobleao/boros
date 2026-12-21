import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Application, ProjectConfig } from "@boros/application";
import { CommandGates } from "@boros/gates-command";
import { DEFAULT_POLICY, InstantSchema, type Policy } from "@boros/kernel";
import { ScriptedRuntime } from "@boros/runtime-scripted";
import { SqliteStore } from "@boros/store-sqlite";
import { GitWorkspaces } from "@boros/workspace-git";
import { DATABASE_FILE, EVIDENCE_FOLDER, WORKSPACES_FOLDER } from "./constants.ts";

export type Installation = {
  readonly dataDir: string;
  readonly project: ProjectConfig;
  readonly policy?: Policy;
};

/**
 * Builds the application with real adapters. This is the only place that knows which adapter
 * stands behind each port.
 */
export function compose({ dataDir, project, policy }: Installation): Application {
  mkdirSync(dataDir, { recursive: true });
  return {
    store: new SqliteStore(join(dataDir, DATABASE_FILE)),
    clock: { now: () => InstantSchema.parse(Date.now()) },
    ids: { next: () => randomUUID() },
    policy: policy ?? DEFAULT_POLICY,
    projects: { find: (id) => (id === project.id ? project : undefined) },
    runtime: new ScriptedRuntime(),
    workspaces: new GitWorkspaces(join(dataDir, WORKSPACES_FOLDER)),
    gates: new CommandGates(join(dataDir, EVIDENCE_FOLDER)),
  };
}
