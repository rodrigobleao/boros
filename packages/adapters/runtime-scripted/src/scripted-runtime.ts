import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentRuntime, RunRequest } from "@boros/application";
import type { RunOutcome } from "@boros/kernel";
import { type Action, parseScript } from "./script.ts";

/** Carries out one action. Answers why the run fails, or nothing when it goes on. */
async function carryOut(action: Action, request: RunRequest): Promise<string | undefined> {
  const inWorkspace = (path: string) => join(request.workspace.path, path);
  switch (action.kind) {
    case "write":
      await mkdir(dirname(inWorkspace(action.path)), { recursive: true });
      await writeFile(inWorkspace(action.path), action.content);
      return undefined;
    case "remove":
      await rm(inWorkspace(action.path), { force: true, recursive: true });
      return undefined;
    case "wait":
      await sleep(action.ms);
      return undefined;
    case "fail":
      return action.untilAttempt === undefined || request.attempt < action.untilAttempt
        ? action.why
        : undefined;
  }
}

/**
 * A runtime with no model behind it: the instructions of the step are a script, and it follows the
 * script. It makes the whole path from an intent to the trunk testable, repeatable and free.
 */
export class ScriptedRuntime implements AgentRuntime {
  async execute(request: RunRequest): Promise<RunOutcome> {
    const parsed = parseScript(request.instructions);
    if ("problem" in parsed) return { kind: "failed", why: `Not a script. ${parsed.problem}` };
    for (const action of parsed.script.actions) {
      const failure = await carryOut(action, request);
      if (failure !== undefined) return { kind: "failed", why: failure };
    }
    return { kind: "succeeded", summary: `Carried out ${parsed.script.actions.length} actions.` };
  }
}
