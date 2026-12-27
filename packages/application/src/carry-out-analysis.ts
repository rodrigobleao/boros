import { type AnalysisOutcome, type Answer, type Effect, MICRO_USD_PER_USD } from "@boros/kernel";
import {
  ANALYST_JSON_SCHEMA,
  ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
  type AnalystAnswer,
  AnalystAnswerSchema,
  canAnalystGoOn,
} from "./analyst-answer.ts";
import { analystBriefOf } from "./analyst-brief.ts";
import { readWorkForAnalyst } from "./analyzed-work.ts";
import { clip, isolationFor, limitsOf, postponedBy, refusalOf, reportOf } from "./ask-runtime.ts";
import type { Application, PendingEffect } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import type { RunEnding, RunRequest } from "./run-contract.ts";

type AnalyzeEffect = Extract<Effect, { kind: "AnalyzeSpending" }>;

const NO_ANALYSIS = "The analyst ended without the answer that was asked.";

function outcomeOfGoOn({ forecastUsd, why }: Extract<AnalystAnswer, { answer: "go_on" }>): AnalysisOutcome {
  // why: a forecast has no upper limit, and the log holds only whole numbers that are exact; held by "takes a forecast larger than the log can hold as the largest that it holds"
  const forecastMicroUsd = Math.min(Math.round(forecastUsd * MICRO_USD_PER_USD), Number.MAX_SAFE_INTEGER);
  return { kind: "go_on", forecastMicroUsd, why: clip(why) };
}

function readAnalysis(answer: unknown): AnalysisOutcome {
  const read = AnalystAnswerSchema.safeParse(answer);
  if (!read.success) return { kind: "failed", why: refusalOf(NO_ANALYSIS, read.error) };
  switch (read.data.answer) {
    case "go_on":
      return outcomeOfGoOn(read.data);
    case "replan":
      return { kind: "replan", why: clip(read.data.why) };
    case "end":
      return { kind: "end", why: clip(read.data.why) };
  }
}

function analysisOutcomeOf(app: Pick<Application, "clock" | "policy">, ending: RunEnding): AnalysisOutcome {
  switch (ending.kind) {
    case "answered":
      return readAnalysis(ending.answer);
    case "failed":
      return { kind: "failed", why: clip(ending.why) };
    case "postponed":
      return postponedBy(app, ending);
  }
}

async function requestAnalysis(
  app: Application,
  project: ProjectConfig,
  { stream, id }: PendingEffect,
  effect: AnalyzeEffect,
): Promise<RunRequest> {
  return {
    run: { stream, id },
    purpose: "analyze",
    workspace: await app.workspaces.locate(project, stream),
    step: effect.step,
    attempt: effect.attempt,
    route: effect.route,
    instructions: effect.instructions,
    brief: {
      opening: analystBriefOf({ ...effect, work: await readWorkForAnalyst(app, project, stream) }),
    },
    limits: limitsOf(app),
    isolation: isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: canAnalystGoOn(effect) ? ANALYST_JSON_SCHEMA : ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
  };
}

export async function carryOutAnalysis(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: AnalyzeEffect,
): Promise<Answer> {
  const report = await reportOf(app, pending, () => requestAnalysis(app, project, pending, effect));
  return { type: "ReportAnalysis", outcome: analysisOutcomeOf(app, report.ending), usage: report.usage };
}
