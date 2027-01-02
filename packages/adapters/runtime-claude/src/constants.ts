import { MARKS_VARIABLE } from "@boros/jobs";
import { MS_PER_SECOND } from "@boros/kernel";

/**
 * The tools a run has. Reading, searching, editing and the shell are what a step of code needs.
 * No web, no subagents and no questions to a person: a run is one agent, alone, in one folder.
 */
export const TOOLS = ["Read", "Glob", "Grep", "Edit", "Write", "Bash"];

/**
 * The variant of this runtime that reads less on every turn: a short prompt in place of the one of
 * Claude Code, and no tools for searching, which the shell does. Measured on 21 December 2026, one
 * turn reads 5,300 tokens before the work instead of 9,300.
 */
export const LEAN_VARIANT = "lean";

export const LEAN_TOOLS = ["Read", "Edit", "Write", "Bash"];

export const LEAN_PROMPT = [
  "You are a software engineer working alone in the folder you are started in.",
  "Use your tools to read, search, change files and run commands. Make independent calls together.",
  "Say what you did plainly and briefly.",
].join("\n");

export const FETCH_TOOL = "WebFetch";

export const WEB_TOOLS = ["WebSearch", FETCH_TOOL];

export const FIRST_ANSWERED_HTTP_STATUS = 200;

export const FIRST_HTTP_STATUS_PAST_ANSWERED = 300;

export const RESEARCH_FOLDER_PREFIX = "boros-research-";

/** The tools that change files. A run that only reads, such as a review, does not have them. */
export const FILE_WRITERS = ["Edit", "Write"];

/**
 * What is approved by rule: changing and creating files in the working folder, each file tool by its
 * own rule. Reading in the working folder needs no approval, and a shell command held in the sandbox
 * runs without one. Whatever is left would be asked of a person, and `approver.ts` answers it.
 */
export const APPROVED = ["Edit(*)", "Write(*)"];

/** The file that ties a workspace to its repository. A run reads through it and never writes it. */
export const WORKSPACE_LINK = ".git";

/** A guide longer than this is cut: it is read on every run, and a map is short. */
export const MAX_GUIDE_CHARS = 30_000;

/** How long a run has to end after it was asked to, before its process is ended. */
export const INTERRUPT_GRACE_MS = 10 * MS_PER_SECOND;

/**
 * How long a reading of the quota waits for Claude Code to start and answer the usage request: it
 * takes a few seconds, and `boros quota` and `GET /v1/quota` must not hang on a program that does not.
 */
export const QUOTA_READ_LIMIT_MS = 30 * MS_PER_SECOND;

export const LEADER_END_GRACE_MS = MS_PER_SECOND;

/** Claude Code reports the instant a limit resets in seconds. */
export const MS_PER_RESET_UNIT = MS_PER_SECOND;

export const MODEL_KEY_FILE_VARIABLE = "GOOGLE_APPLICATION_CREDENTIALS";

export const MODEL_CREDENTIAL_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  MODEL_KEY_FILE_VARIABLE,
] as const;

export const TEMPORARY_FOLDER_VARIABLE = "TMPDIR";

// why: Claude Code does not hand its own TMPDIR to the commands that it holds in its sandbox; held by "tells Claude Code where to make the temporary folder of its commands, which do not get its own"
const TEMPORARY_FOLDER_OF_COMMANDS_VARIABLE = "CLAUDE_CODE_TMPDIR";

export const TEMPORARY_FOLDER_VARIABLES = [
  TEMPORARY_FOLDER_VARIABLE,
  TEMPORARY_FOLDER_OF_COMMANDS_VARIABLE,
] as const;

export const PASSED_ON = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TERM",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "ANTHROPIC_VERTEX_PROJECT_ID",
  "CLOUD_ML_REGION",
  "AWS_PROFILE",
  "AWS_REGION",
  ...MODEL_CREDENTIAL_VARIABLES,
  MARKS_VARIABLE,
];
