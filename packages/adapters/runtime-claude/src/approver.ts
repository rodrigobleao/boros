import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { RunRequest } from "@boros/application";
import { z } from "zod";
import { WEB_TOOLS, WORKSPACE_LINK } from "./constants.ts";

/**
 * Who answers when Claude Code would ask a person. A run has no person. Left alone, Claude Code
 * denies whatever it would have asked about, which costs a turn and sends the agent looking for a
 * way around. So boros answers in the place of the person, and says why when the answer is no.
 *
 * - A shell command is approved. It runs in the sandbox, and there is no way to run one outside it.
 * - A change to a file is approved when the file is inside the workspace, whatever its name. Claude
 *   Code asks about folders such as `.claude` or `.vscode` because they configure tools on the
 *   machine of a developer. Here they are content of the project like any other: nothing in a
 *   workspace configures a session of boros, and what reaches the trunk passes the gates first.
 * - Everything else is refused, and so is every change to a file in a run that only reads.
 *
 * The link between the workspace and its repository is never approved.
 */

const SHELL = "Bash";
const FILE_WRITERS: ReadonlySet<string> = new Set(["Edit", "Write", "NotebookEdit"]);

const TargetSchema = z.object({
  file_path: z.string().optional(),
  notebook_path: z.string().optional(),
});

const APPROVED: PermissionResult = { behavior: "allow" };

const OUTSIDE: PermissionResult = {
  behavior: "deny",
  message: "This run may change files only inside its own workspace, and never the .git of the workspace.",
};

const READS_ONLY: PermissionResult = {
  behavior: "deny",
  message: "This run only reads: it may change no file, and nobody can approve a change while it goes on.",
};

const WEB_ONLY: PermissionResult = {
  behavior: "deny",
  message:
    "This run reaches the web and nothing else: it may only search the web and fetch a page, and nobody can approve another call while it goes on.",
};

const NOT_FOR_A_RUN: PermissionResult = {
  behavior: "deny",
  message: "This call is not allowed in a run, and nobody can approve it while the run goes on.",
};

/**
 * The real place of a path, links followed, also when its last parts do not exist yet. A file about
 * to be created has no real path of its own: its place is that of the nearest folder that exists.
 */
function realPlace(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(realPlace(parent), basename(path));
}

/** Whether a path is inside the workspace and is not the link to its repository, nor under it. */
export function isWorkOf(workspace: string, path: string): boolean {
  const root = realPlace(workspace);
  const inside = relative(root, realPlace(resolve(workspace, path)));
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return false;
  return inside.split(sep)[0] !== WORKSPACE_LINK;
}

/** The answer of boros to one call of a tool that Claude Code would ask a person about. */
export function answerFor(
  workspace: string,
  tool: string,
  input: unknown,
  access: RunRequest["access"],
): PermissionResult {
  switch (access) {
    case "web":
      return WEB_TOOLS.includes(tool) ? APPROVED : WEB_ONLY;
    case "write":
    case "read":
      return answerForRunOfCode(workspace, tool, input, access);
  }
}

function answerForRunOfCode(
  workspace: string,
  tool: string,
  input: unknown,
  access: Exclude<RunRequest["access"], "web">,
): PermissionResult {
  if (tool === SHELL) return APPROVED;
  if (!FILE_WRITERS.has(tool)) return NOT_FOR_A_RUN;
  switch (access) {
    case "write": {
      const target = TargetSchema.safeParse(input);
      const path = target.success ? (target.data.file_path ?? target.data.notebook_path) : undefined;
      return path !== undefined && isWorkOf(workspace, path) ? APPROVED : OUTSIDE;
    }
    case "read":
      return READS_ONLY;
  }
}

/** What Claude Code calls in the place of a person, for a run in this workspace. */
export function approverFor(workspace: string, access: RunRequest["access"]): CanUseTool {
  return async (tool, input) => answerFor(workspace, tool, input, access);
}
