import { MS_PER_SECOND } from "@boros/kernel";

/** The program of Codex, found through the search path of boros. */
export const CODEX_PROGRAM = "codex";

/** The files of a run that this adapter keeps in the workspace's sibling folder of temporary files. */
export const SCHEMA_FILE = "verdict.schema.json";
export const ANSWER_FILE = "answer.json";

/** How long Codex has to end after it was asked to, before its process is ended. */
export const INTERRUPT_GRACE_MS = 10 * MS_PER_SECOND;

/**
 * What the process of Codex may see of the environment of boros: what a program needs to run, and
 * where Codex keeps its sign-in. Nothing else is passed on.
 */
export const PASSED_ON = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TERM",
  "CODEX_HOME",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
];
