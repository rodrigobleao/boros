import { existsSync } from "node:fs";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunEnding, RunReport, RunRequest, VendorRuntime } from "@boros/application";
import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { z } from "zod";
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
      // why: a wait ends at once when the run is told to stop, and the run ends there; held by "ends at once when it is told to stop in the middle of a wait, and does nothing of what came next"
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

function answerInstructionsWrittenInJson(request: RunRequest, whyNotJson: string): RunEnding {
  try {
    return { kind: "answered", answer: JSON.parse(request.instructions) };
  } catch {
    return { kind: "failed", why: whyNotJson };
  }
}

const NO_PLAN = "The scripted runtime plans only an intent that is a plan written in JSON.";

const NO_INTERVIEW_ANSWER = "The scripted runtime interviews only with an answer written in JSON.";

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

const DIAGNOSIS = {
  cause: "The scripted diagnoser was told to find a cause.",
  evidence: "The route of the diagnosis names a diagnoser that finds one.",
  advice: "Follow the script of the step.",
};

/**
 * The diagnosers that this runtime has in place of models, by the name the route gives: one that
 * finds a cause, and one that answers nothing of the kind.
 */
const DIAGNOSERS: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ["finds", DIAGNOSIS],
  ["finds-nothing", { opinion: "The step is hard." }],
]);

const DEFAULT_DIAGNOSER = "finds";

/** A diagnosis has no script either: its diagnoser answers, and touches nothing. */
function diagnosis(request: RunRequest): RunEnding {
  const name = request.route.model ?? DEFAULT_DIAGNOSER;
  if (!DIAGNOSERS.has(name)) {
    return { kind: "failed", why: `The scripted runtime has no diagnoser named ${name}.` };
  }
  return { kind: "answered", answer: DIAGNOSERS.get(name) };
}

/** An intent that holds the new plan to answer. What the plan holds is for whoever asked to read. */
const WithNewPlanSchema = z.object({ replan: z.record(z.string(), z.unknown()) });

const NO_NEW_PLAN =
  "The scripted runtime plans again only an intent that is written in JSON and holds, under `replan`, the plan to answer.";

/**
 * A new plan of what is left is in the intent too, beside the plan that the intent may be: under
 * `replan`, written in JSON, and answered as it is.
 */
function replanning(request: RunRequest): RunEnding {
  try {
    const { replan } = WithNewPlanSchema.parse(JSON.parse(request.instructions));
    return { kind: "answered", answer: replan };
  } catch {
    return { kind: "failed", why: NO_NEW_PLAN };
  }
}

/** How a request ends, by what it is for. */
function endingOf(request: RunRequest, stop: AbortSignal | undefined): RunEnding | Promise<RunEnding> {
  switch (request.purpose) {
    case "plan":
      return answerInstructionsWrittenInJson(request, NO_PLAN);
    case "interview":
      return answerInstructionsWrittenInJson(request, NO_INTERVIEW_ANSWER);
    case "replan":
      return replanning(request);
    case "propose":
      return proposing(request);
    case "diagnose":
      return diagnosis(request);
    case "review":
      return review(request);
    case "implement":
      return follow(request, stop);
  }
}

/**
 * A runtime with no model behind it: the instructions of the step are a script, and it follows the
 * script. A review is answered by a reviewer that always says the same, a diagnosis by a diagnoser
 * that does, a planning by the plan that the intent already is, a new plan of what is left by the
 * one that the intent holds for that, an interview by the answer that the instructions already are,
 * and a proposal by what the project wrote for it. It makes the whole path from an intent to the
 * trunk testable, repeatable and free. It remembers nothing: a run that is asked for again is
 * followed again, which costs nothing.
 */
export class ScriptedRuntime implements VendorRuntime {
  async start(request: RunRequest, stop?: AbortSignal): Promise<RunReport> {
    const startedAt = Date.now();
    const ending = await endingOf(request, stop);
    return { ending, usage: { ...NO_USAGE, durationMs: Date.now() - startedAt } };
  }
}
