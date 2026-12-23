import { existsSync } from "node:fs";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunEnding, RunReport, RunRequest, VendorRuntime } from "@boros/application";
import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { type Action, parseScript } from "./script.ts";

const TOLD_TO_STOP = "The script was told to stop.";

/**
 * Carries out one action. Answers how the run ends because of it, or nothing when the run goes on.
 * A wait ends at once when the run is told to stop, and the run ends there.
 */
async function carryOut(
  action: Action,
  request: RunRequest,
  stop: AbortSignal | undefined,
): Promise<RunEnding | undefined> {
  const inWorkspace = (path: string) => join(request.workspace.path, path);
  switch (action.kind) {
    case "write":
      await mkdir(dirname(inWorkspace(action.path)), { recursive: true });
      await writeFile(inWorkspace(action.path), action.content);
      return undefined;
    case "append":
      await mkdir(dirname(inWorkspace(action.path)), { recursive: true });
      await appendFile(inWorkspace(action.path), action.content);
      return undefined;
    case "remove":
      await rm(inWorkspace(action.path), { force: true, recursive: true });
      return undefined;
    case "wait":
      await sleep(action.ms, undefined, { signal: stop }).catch(() => undefined);
      return stop?.aborted ? { kind: "failed", why: TOLD_TO_STOP } : undefined;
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

async function follow(request: RunRequest, stop: AbortSignal | undefined): Promise<RunEnding> {
  const parsed = parseScript(request.instructions);
  if ("problem" in parsed) return { kind: "failed", why: `Not a script. ${parsed.problem}` };
  for (const action of parsed.script.actions) {
    const ending = await carryOut(action, request, stop);
    if (ending) return ending;
  }
  const summary = `Carried out ${parsed.script.actions.length} actions.`;
  return { kind: "answered", answer: { status: "done", summary } };
}

const APPROVAL = { verdict: "approve", findings: [] };

const REJECTION = {
  verdict: "reject",
  findings: [
    {
      path: "README.md",
      problem: "The scripted reviewer was told to find a problem.",
      evidence: "The route of the review names a reviewer that rejects.",
    },
  ],
};

/**
 * The reviewers that this runtime has in place of models, by the name the route gives: one that
 * approves, one that rejects, and one that rejects the first time it reads a change.
 */
const REVIEWERS: Readonly<Record<string, (round: number) => unknown>> = {
  approve: () => APPROVAL,
  reject: () => REJECTION,
  "reject-once": (round) => (round === 1 ? REJECTION : APPROVAL),
};

const DEFAULT_REVIEWER = "approve";

/** A review has no script to follow: its reviewer answers, and touches nothing. */
function review(request: RunRequest): RunEnding {
  const name = request.route.model ?? DEFAULT_REVIEWER;
  const reviewer = REVIEWERS[name];
  if (!reviewer) return { kind: "failed", why: `The scripted runtime has no reviewer named ${name}.` };
  return { kind: "answered", answer: reviewer(request.attempt) };
}

/**
 * A planning has no script either. This runtime plans only an intent that is already a plan,
 * written in JSON, and answers it as it is.
 */
function planning(request: RunRequest): RunEnding {
  try {
    return { kind: "answered", answer: JSON.parse(request.instructions) };
  } catch {
    return {
      kind: "failed",
      why: "The scripted runtime plans only an intent that is a plan written in JSON.",
    };
  }
}

/**
 * The variable of a project that holds what this runtime proposes for it: the answer of a proposer,
 * written in JSON. It is the script of a proposal, as the instructions of a step are the script of a run.
 */
export const PROPOSALS_VARIABLE = "BOROS_SCRIPTED_PROPOSALS";

/**
 * A proposal has no model behind it either. This runtime proposes what the project wrote in that
 * variable, as it is, and nothing for a project that wrote none.
 */
function proposing(request: RunRequest): RunEnding {
  const written = request.environment[PROPOSALS_VARIABLE];
  if (written === undefined) return { kind: "answered", answer: { proposals: [] } };
  try {
    return { kind: "answered", answer: JSON.parse(written) };
  } catch {
    return {
      kind: "failed",
      why: `The scripted runtime proposes only what the variable ${PROPOSALS_VARIABLE} says in JSON.`,
    };
  }
}

/** How a request ends, by what it is for. */
function endingOf(request: RunRequest, stop: AbortSignal | undefined): RunEnding | Promise<RunEnding> {
  if (request.purpose === "plan") return planning(request);
  if (request.purpose === "propose") return proposing(request);
  return request.purpose === "review" ? review(request) : follow(request, stop);
}

/**
 * A runtime with no model behind it: the instructions of the step are a script, and it follows the
 * script. A review is answered by a reviewer that always says the same, a planning by the plan
 * that the intent already is, and a proposal by what the project wrote for it. It makes the whole path from an intent to the trunk testable,
 * repeatable and free.
 * It remembers nothing: a run that is asked for again is followed again, which costs nothing.
 */
export class ScriptedRuntime implements VendorRuntime {
  async start(request: RunRequest, stop?: AbortSignal): Promise<RunReport> {
    const startedAt = Date.now();
    const ending = await endingOf(request, stop);
    return { ending, usage: { ...NO_USAGE, durationMs: Date.now() - startedAt } };
  }
}
