import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { RUN_VERDICT_JSON_SCHEMA, type RunRequest } from "@boros/application";
import { approverFor } from "./approver.ts";
import { APPROVED, PASSED_ON, TOOLS, WORKSPACE_LINK } from "./constants.ts";

export type SessionParts = {
  /** Ends the process of the agent when it is aborted. */
  readonly abort: AbortController;
  /** The environment of boros, from which the agent gets only what it needs. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** How to work in the repository, as the repository says it. */
  readonly guide: string | undefined;
  /** The session to pick up, when the run goes on from another. */
  readonly resume: string | undefined;
};

/** The part of the environment of boros that the process of the agent gets. */
export function environmentFor(all: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(
    PASSED_ON.flatMap((name) => {
      const value = all[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

/** A rule that keeps the file tools away from a path, and from everything under it. */
function neverRead(path: string): string[] {
  // Two slashes anchor the rule at the root of the file system. One would anchor it at the working folder.
  return [`Read(/${path})`, `Read(/${path}/**)`];
}

/**
 * How Claude Code is started for a run. Three things keep the agent in its place, because none of
 * them does it alone: the sandbox holds every shell command to the workspace and to no network, the
 * file tools are refused outside the working folder, and nothing the workspace holds configures the
 * session. A settings file there could name a program that runs outside the sandbox.
 *
 * Inside those limits nothing is left for a person to answer: boros answers in their place.
 */
export function optionsFor(request: RunRequest, parts: SessionParts): Options {
  const workspace = request.workspace.path;
  const { isolation, route, limits } = request;
  return {
    abortController: parts.abort,
    cwd: workspace,
    env: { ...environmentFor(parts.environment), ...request.environment },
    ...(route.model === undefined ? {} : { model: route.model }),
    ...(route.effort === undefined ? {} : { effort: route.effort }),
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      ...(parts.guide === undefined ? {} : { append: parts.guide }),
    },
    settingSources: [],
    strictMcpConfig: true,
    tools: [...TOOLS],
    allowedTools: [...APPROVED],
    disallowedTools: isolation.deniedReadPaths.flatMap(neverRead),
    // What would be asked of a person is asked of boros. Nothing is left to the session to decide.
    permissionMode: "default",
    canUseTool: approverFor(workspace),
    settings: {
      permissions: {
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
      },
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [workspace, ...isolation.writablePaths],
        denyWrite: [join(workspace, WORKSPACE_LINK)],
        denyRead: [...isolation.deniedReadPaths],
      },
      network: { allowedDomains: [...isolation.allowedDomains], strictAllowlist: true },
    },
    outputFormat: { type: "json_schema", schema: RUN_VERDICT_JSON_SCHEMA },
    maxBudgetUsd: limits.costUsd,
    ...(parts.resume === undefined ? {} : { resume: parts.resume }),
  };
}
