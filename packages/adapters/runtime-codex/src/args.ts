import type { RunRequest } from "@boros/application";
import { PASSED_ON } from "./constants.ts";

export type InvocationFiles = {
  /** The JSON Schema that the last answer of the agent is held to. */
  readonly schema: string;
  /** Where Codex writes the last answer of the agent. */
  readonly answer: string;
};

/** The part of the environment of boros that the process of Codex gets, plus the variables of the project. */
export function environmentFor(
  all: Readonly<Record<string, string | undefined>>,
  project: Readonly<Record<string, string>>,
): Record<string, string> {
  const passed = PASSED_ON.flatMap((name) => {
    const value = all[name];
    return value === undefined ? [] : [[name, value]];
  });
  return { ...Object.fromEntries(passed), ...project };
}

/**
 * The arguments of `codex exec` for a run. The prompt is given on the standard input, so it is never
 * read as an option. Codex holds its shell commands in its own sandbox: they write in the workspace
 * and in the folders the isolation adds, and reach no network. A run that only reads, such as a
 * review, writes nowhere. Codex never asks a person: what it may not do, it does not do. No
 * settings of the user and no rules of the folder are loaded.
 *
 * `session` is the session to pick up. A session picked up keeps the model it started with.
 */
export function argumentsFor(
  request: RunRequest,
  files: InvocationFiles,
  session: string | undefined,
): string[] {
  const { route, isolation, workspace } = request;
  const start = session === undefined ? ["exec"] : ["exec", "resume", session];
  const writes = request.access === "write";
  const added = writes && session === undefined ? isolation.writablePaths : [];
  return [
    ...start,
    "--json",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    "-c",
    'approval_policy="never"',
    "-c",
    `sandbox_mode="${writes ? "workspace-write" : "read-only"}"`,
    "-c",
    "sandbox_workspace_write.network_access=false",
    ...(route.effort === undefined ? [] : ["-c", `model_reasoning_effort="${route.effort}"`]),
    ...(route.model === undefined ? [] : ["-m", route.model]),
    ...(session === undefined ? ["-C", workspace.path] : []),
    ...added.flatMap((path) => ["--add-dir", path]),
    "--output-schema",
    files.schema,
    "-o",
    files.answer,
    "-",
  ];
}
