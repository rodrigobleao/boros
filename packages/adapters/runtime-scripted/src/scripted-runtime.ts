import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentRuntime, RunEnding, RunReport, RunRequest } from "@boros/application";
import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { type Action, parseScript } from "./script.ts";

/** Carries out one action. Answers how the run ends because of it, or nothing when the run goes on. */
async function carryOut(action: Action, request: RunRequest): Promise<RunEnding | undefined> {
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
    case "postpone": {
      const marker = inWorkspace(action.marker);
      if (existsSync(marker)) {
        await rm(marker);
        return undefined;
      }
      await mkdir(dirname(marker), { recursive: true });
      await writeFile(marker, "");
      const until = InstantSchema.parse(Date.now() + action.ms);
      return { kind: "postponed", why: "The script says to come back later.", until };
    }
    case "fail":
      return action.untilAttempt === undefined || request.attempt < action.untilAttempt
        ? { kind: "failed", why: action.why }
        : undefined;
  }
}

async function follow(request: RunRequest): Promise<RunEnding> {
  const parsed = parseScript(request.instructions);
  if ("problem" in parsed) return { kind: "failed", why: `Not a script. ${parsed.problem}` };
  for (const action of parsed.script.actions) {
    const ending = await carryOut(action, request);
    if (ending) return ending;
  }
  return { kind: "succeeded", summary: `Carried out ${parsed.script.actions.length} actions.` };
}

/**
 * A runtime with no model behind it: the instructions of the step are a script, and it follows the
 * script. It makes the whole path from an intent to the trunk testable, repeatable and free.
 * It remembers nothing: a run that is asked for again is followed again, which costs nothing.
 */
export class ScriptedRuntime implements AgentRuntime {
  async resume(): Promise<undefined> {
    return undefined;
  }

  async start(request: RunRequest): Promise<RunReport> {
    const startedAt = Date.now();
    const ending = await follow(request);
    return { ending, usage: { ...NO_USAGE, durationMs: Date.now() - startedAt } };
  }
}
