import { existsSync } from "node:fs";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  isGoOnOffered,
  isStopOffered,
  type RunEnding,
  type RunReport,
  type RunRequest,
  type SaySession,
  type VendorRuntime,
} from "@boros/application";
import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { z } from "zod";
import { researchAsScripted, type ScriptedOutcome } from "./research.ts";
import { type Action, parseScript } from "./script.ts";

const MODEL_WHEN_ROUTE_NAMES_NONE = "scripted";

const TOLD_TO_STOP = "The script was told to stop.";

async function carryOutScriptAction(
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
    case "out_of_reach":
      return { kind: "answered", answer: { status: "out_of_reach", summary: action.why } };
  }
}

async function followScriptOfStep(request: RunRequest, stop: AbortSignal | undefined): Promise<RunEnding> {
  const parsed = parseScript(request.instructions);
  if ("problem" in parsed) return { kind: "failed", why: `Not a script. ${parsed.problem}` };
  for (const action of parsed.script.actions) {
    const ending = await carryOutScriptAction(action, request, stop);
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

const REVIEWERS_BY_MODEL_OF_ROUTE: Readonly<Record<string, (round: number) => unknown>> = {
  approve: () => APPROVAL,
  reject: () => REJECTION,
  "reject-once": (round) => (round === 1 ? REJECTION : APPROVAL),
};

const DEFAULT_REVIEWER = "approve";

function answerReviewWithScriptedReviewer(request: RunRequest): RunEnding {
  const name = request.route.model ?? DEFAULT_REVIEWER;
  const reviewer = REVIEWERS_BY_MODEL_OF_ROUTE[name];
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

export const PROPOSALS_VARIABLE = "BOROS_SCRIPTED_PROPOSALS";

const NO_FINDING = { findings: [], unexplained: [] };

function answerReadingWrittenInProject(request: RunRequest): RunEnding {
  const written = request.environment[PROPOSALS_VARIABLE];
  if (written === undefined) return { kind: "answered", answer: NO_FINDING };
  try {
    return { kind: "answered", answer: JSON.parse(written) };
  } catch {
    return {
      kind: "failed",
      why: `The scripted runtime reads the days only as the variable ${PROPOSALS_VARIABLE} says in JSON.`,
    };
  }
}

const DIAGNOSIS = {
  cause: "The scripted diagnoser was told to find a cause.",
  evidence: "The route of the diagnosis names a diagnoser that finds one.",
  advice: "Follow the script of the step.",
};

const DIAGNOSERS_BY_MODEL_OF_ROUTE: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ["finds", DIAGNOSIS],
  ["finds-nothing", { opinion: "The step is hard." }],
]);

const DEFAULT_DIAGNOSER = "finds";

function answerDiagnosisWithScriptedDiagnoser(request: RunRequest): RunEnding {
  const name = request.route.model ?? DEFAULT_DIAGNOSER;
  if (!DIAGNOSERS_BY_MODEL_OF_ROUTE.has(name)) {
    return { kind: "failed", why: `The scripted runtime has no diagnoser named ${name}.` };
  }
  return { kind: "answered", answer: DIAGNOSERS_BY_MODEL_OF_ROUTE.get(name) };
}

const ANALYSIS_FAR_ABOVE_ANY_SPENDING = {
  answer: "go_on",
  forecastUsd: 1_000_000,
  why: "The scripted analyst lets every work go on that moved.",
};

const ANALYSIS_THAT_ENDS_THE_WORK = {
  answer: "end",
  why: "The scripted analyst ends a work in which nothing moved.",
};

const ANALYSIS_THAT_STOPS_FOR_A_PERSON = {
  answer: "stop",
  why: "The scripted analyst stops a work whose step used every try.",
};

function answerAnalysisWithScriptedAnalyst(request: RunRequest): RunEnding {
  if (isStopOffered(request.answer)) return { kind: "answered", answer: ANALYSIS_THAT_STOPS_FOR_A_PERSON };
  const answer = isGoOnOffered(request.answer)
    ? ANALYSIS_FAR_ABOVE_ANY_SPENDING
    : ANALYSIS_THAT_ENDS_THE_WORK;
  return { kind: "answered", answer };
}

const IntentWithNewPlanSchema = z.object({ replan: z.record(z.string(), z.unknown()) });

const NO_NEW_PLAN =
  "The scripted runtime plans again only an intent that is written in JSON and holds, under `replan`, the plan to answer.";

function answerNewPlanHeldByIntent(request: RunRequest): RunEnding {
  try {
    const { replan } = IntentWithNewPlanSchema.parse(JSON.parse(request.instructions));
    return { kind: "answered", answer: replan };
  } catch {
    return { kind: "failed", why: NO_NEW_PLAN };
  }
}

async function outcomeOfRequestByPurpose(
  request: RunRequest,
  stop: AbortSignal | undefined,
): Promise<ScriptedOutcome> {
  switch (request.purpose) {
    case "plan":
      return { ending: answerInstructionsWrittenInJson(request, NO_PLAN) };
    case "interview":
      return { ending: answerInstructionsWrittenInJson(request, NO_INTERVIEW_ANSWER) };
    case "replan":
      return { ending: answerNewPlanHeldByIntent(request) };
    case "propose":
      return { ending: answerReadingWrittenInProject(request) };
    case "diagnose":
      return { ending: answerDiagnosisWithScriptedDiagnoser(request) };
    case "analyze":
      return { ending: answerAnalysisWithScriptedAnalyst(request) };
    case "review":
      return { ending: answerReviewWithScriptedReviewer(request) };
    case "implement":
      return { ending: await followScriptOfStep(request, stop) };
    case "research":
      return researchAsScripted(request);
  }
}

function nameSessionOfScript({ access, run, session }: RunRequest): string | undefined {
  return access === "web" ? undefined : (session ?? `scripted-${run.id}`);
}

export class ScriptedRuntime implements VendorRuntime {
  async start(request: RunRequest, stop?: AbortSignal, saySession?: SaySession): Promise<RunReport> {
    const startedAt = Date.now();
    const session = nameSessionOfScript(request);
    if (session !== undefined) saySession?.(session);
    const { ending, fetched } = await outcomeOfRequestByPurpose(request, stop);
    const model = request.route.model ?? MODEL_WHEN_ROUTE_NAMES_NONE;
    const usage = { ...NO_USAGE, turns: 1, durationMs: Date.now() - startedAt, model };
    return {
      ending,
      usage,
      ...(session === undefined ? {} : { session }),
      ...(fetched === undefined ? {} : { fetched }),
    };
  }
}
