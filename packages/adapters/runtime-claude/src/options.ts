import { join, resolve } from "node:path";
import type { HookJSONOutput, Options } from "@anthropic-ai/claude-agent-sdk";
import type { RunRequest } from "@boros/application";
import { MARKS_VARIABLE } from "@boros/jobs";
import { approverFor } from "./approver.ts";
import {
  APPROVED,
  FILE_WRITERS,
  LEAN_PROMPT,
  LEAN_TOOLS,
  LEAN_VARIANT,
  MODEL_CREDENTIAL_VARIABLES,
  MODEL_KEY_FILE_VARIABLE,
  PASSED_ON,
  TEMPORARY_FOLDER_VARIABLE,
  TEMPORARY_FOLDER_VARIABLES,
  TOOLS,
  WEB_TOOLS,
  WORKSPACE_LINK,
} from "./constants.ts";
import { type ExplainWhyNoCommandStarts, leaveOutPathsInsideWorkspace } from "./folders-of-run.ts";

export type SessionParts = {
  /** Ends the process of the agent when it is aborted. */
  readonly abort: AbortController;
  /** The environment of boros, from which the agent gets only what it needs. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** How to work in the repository, as the repository says it. */
  readonly guide: string | undefined;
  /** The session to pick up, when the run goes on from another. */
  readonly resume: string | undefined;
  readonly workingFolder: string;
  readonly explainWhyNoCommandStarts: ExplainWhyNoCommandStarts | undefined;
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

/** The prompt of the session: the one of Claude Code, or a short one, each followed by the guide of the repository. */
function promptFor(
  variant: string | undefined,
  guide: string | undefined,
): NonNullable<Options["systemPrompt"]> {
  if (variant === LEAN_VARIANT) return guide === undefined ? LEAN_PROMPT : `${LEAN_PROMPT}\n\n${guide}`;
  return { type: "preset", preset: "claude_code", ...(guide === undefined ? {} : { append: guide }) };
}

/** The tools of a run: those of its variant, without the ones that change files when it only reads. */
function toolsFor(request: RunRequest): string[] {
  const all = request.route.variant === LEAN_VARIANT ? LEAN_TOOLS : TOOLS;
  switch (request.access) {
    case "write":
      return [...all];
    case "read":
      return all.filter((tool) => !FILE_WRITERS.includes(tool));
    case "web":
      return [...WEB_TOOLS];
  }
}

function toolsApprovedWithoutAsking(request: RunRequest): string[] {
  switch (request.access) {
    case "write":
      return [...APPROVED];
    case "read":
    case "web":
      return [];
  }
}

/**
 * Where the shell commands of a run may write. A run that changes its workspace writes there and
 * where the isolation adds, and never on the link to its repository nor in the repository itself.
 * A run that only reads writes nowhere: its commands still run, and what they would change in the
 * workspace is refused.
 */
function writableFor(request: RunRequest, folder: string): { allowWrite: string[]; denyWrite: string[] } {
  // Named again here, because Claude Code lets git write the repository of the folder it works in.
  const never = request.isolation.protectedPaths;
  switch (request.access) {
    case "write":
      return {
        allowWrite: [folder, ...leaveOutPathsInsideWorkspace(request, request.isolation.writablePaths)],
        denyWrite: [join(folder, WORKSPACE_LINK), ...never],
      };
    case "read":
    case "web":
      return { allowWrite: [], denyWrite: [folder, ...never] };
  }
}

/**
 * What the shell commands of a run may read outside its workspace. Claude Code closes everything
 * there to them once the file tools are kept inside the working folder, the home of the user
 * included. What the isolation opens is opened again, and so is what a run may write: a cache that
 * can be written and not read is of no use.
 */
function readableFor(request: RunRequest): string[] {
  const { readablePaths, writablePaths } = request.isolation;
  switch (request.access) {
    case "write":
    case "read":
      return [...new Set(leaveOutPathsInsideWorkspace(request, [...readablePaths, ...writablePaths]))];
    case "web":
      return [];
  }
}

function variablesOfProjectButMarks({ environment }: RunRequest): Record<string, string> {
  const { [MARKS_VARIABLE]: _marksOfProject, ...others } = environment;
  return others;
}

function variablesOfTemporaryFolder({ environment }: SessionParts): Record<string, string> {
  const folder = environment[TEMPORARY_FOLDER_VARIABLE];
  if (folder === undefined || folder === "") return {};
  return Object.fromEntries(TEMPORARY_FOLDER_VARIABLES.map((name) => [name, folder]));
}

function variablesFor(request: RunRequest, parts: SessionParts): Record<string, string> {
  switch (request.access) {
    case "write":
    case "read":
      return {
        ...environmentFor(parts.environment),
        ...variablesOfProjectButMarks(request),
        ...variablesOfTemporaryFolder(parts),
      };
    case "web":
      return { ...environmentFor(parts.environment), ...variablesOfTemporaryFolder(parts) };
  }
}

function modelKeyFilesIn(
  environment: Readonly<Record<string, string | undefined>>,
  workingFolder: string,
): string[] {
  const keyFile = environment[MODEL_KEY_FILE_VARIABLE];
  return keyFile === undefined || keyFile === "" ? [] : [resolve(workingFolder, keyFile)];
}

function answerBeforeCallOfTool(explain: ExplainWhyNoCommandStarts): HookJSONOutput {
  const why = explain();
  if (why === undefined) return {};
  return {
    continue: false,
    stopReason: why,
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: why,
    },
  };
}

function askBeforeEachCallOfTool(explain: ExplainWhyNoCommandStarts | undefined): Pick<Options, "hooks"> {
  if (explain === undefined) return {};
  const hooks = [async () => answerBeforeCallOfTool(explain)];
  return { hooks: { PreToolUse: [{ hooks, onFailure: "block" }] } };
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
  const { isolation, route, limits } = request;
  const env = variablesFor(request, parts);
  const deniedKeyFiles = modelKeyFilesIn(env, parts.workingFolder);
  return {
    abortController: parts.abort,
    cwd: parts.workingFolder,
    env,
    ...(route.model === undefined ? {} : { model: route.model }),
    ...(route.effort === undefined ? {} : { effort: route.effort }),
    systemPrompt: promptFor(route.variant, parts.guide),
    settingSources: [],
    strictMcpConfig: true,
    tools: toolsFor(request),
    allowedTools: toolsApprovedWithoutAsking(request),
    disallowedTools: isolation.deniedReadPaths.flatMap(neverRead),
    // What would be asked of a person is asked of boros. Nothing is left to the session to decide.
    permissionMode: "default",
    canUseTool: approverFor(parts.workingFolder, request.access),
    ...askBeforeEachCallOfTool(parts.explainWhyNoCommandStarts),
    settings: {
      autoContinueAtUsageLimit: false,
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
        ...writableFor(request, parts.workingFolder),
        denyRead: [...new Set([...isolation.deniedReadPaths, ...deniedKeyFiles])],
        allowRead: readableFor(request),
      },
      network: {
        allowedDomains: [...isolation.allowedDomains],
        strictAllowlist: true,
        ...(isolation.localPorts ? { allowLocalBinding: true } : {}),
      },
      credentials: {
        envVars: MODEL_CREDENTIAL_VARIABLES.map((name) => ({ name, mode: "deny" })),
        files: deniedKeyFiles.map((path) => ({ path, mode: "deny" })),
      },
    },
    outputFormat: { type: "json_schema", schema: request.answer },
    maxBudgetUsd: limits.costUsd,
    ...(parts.resume === undefined ? {} : { resume: parts.resume }),
  };
}
