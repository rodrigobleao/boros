import { type AnalysisOutcome, type Answer, type Effect, MICRO_USD_PER_USD } from "@boros/kernel";
import type { z } from "zod";
import {
  cutAgentWordsWithoutKeys,
  isolationFor,
  limitsOf,
  nameSessionCutShort,
  postponedBy,
  refusalOf,
  reportOf,
} from "../agent/ask-runtime.ts";
import type { RunEnding, RunRequest } from "../agent/run-contract.ts";
import { briefSessionThatOnlyReads } from "../briefs/past-limit-told.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import {
  ANALYST_JSON_SCHEMA,
  ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
  type AnalystAnswer,
  AnalystAnswerSchema,
  canAnalystGoOn,
} from "./analyst-answer.ts";
import { analystBriefOf } from "./analyst-brief.ts";
import { type AnalyzedWork, readWorkForAnalyst } from "./analyzed-work.ts";

type AskOfAnalyst = Extract<Effect, { kind: "AnalyzeSpending" | "AnalyzeLadderEnd" }>;

export type QuestionToAnalyst<Read> = {
  readonly writeBrief: (work: AnalyzedWork) => string;
  readonly jsonSchema: Readonly<Record<string, unknown>>;
  readonly answerSchema: z.ZodType<Read>;
  readonly describeOutcome: (answer: Read) => AnalysisOutcome;
};

const NO_ANALYSIS = "The analyst ended without the answer that was asked.";

function outcomeOfGoOn({ forecastUsd, why }: Extract<AnalystAnswer, { answer: "go_on" }>): AnalysisOutcome {
  // why: a forecast has no upper limit, and the log holds only whole numbers that are exact; held by "takes a forecast larger than the log can hold as the largest that it holds"
  const forecastMicroUsd = Math.min(Math.round(forecastUsd * MICRO_USD_PER_USD), Number.MAX_SAFE_INTEGER);
  return { kind: "go_on", forecastMicroUsd, why: cutAgentWordsWithoutKeys(why) };
}

function outcomeOfAnalysis(answer: AnalystAnswer): AnalysisOutcome {
  switch (answer.answer) {
    case "go_on":
      return outcomeOfGoOn(answer);
    case "replan":
      return { kind: "replan", why: cutAgentWordsWithoutKeys(answer.why) };
    case "end":
      return { kind: "end", why: cutAgentWordsWithoutKeys(answer.why) };
  }
}

function readAnswerToQuestion<Read>(
  { answerSchema, describeOutcome }: QuestionToAnalyst<Read>,
  answer: unknown,
): AnalysisOutcome {
  const read = answerSchema.safeParse(answer);
  return read.success
    ? describeOutcome(read.data)
    : { kind: "failed", why: refusalOf(NO_ANALYSIS, read.error) };
}

function analysisOutcomeOf<Read>(
  app: Pick<Application, "clock" | "policy">,
  question: QuestionToAnalyst<Read>,
  ending: RunEnding,
): AnalysisOutcome {
  switch (ending.kind) {
    case "answered":
      return readAnswerToQuestion(question, ending.answer);
    case "failed":
      return { kind: "failed", why: cutAgentWordsWithoutKeys(ending.why) };
    case "postponed":
      return postponedBy(app, ending);
    case "invalid_request":
      return { kind: "invalid_request", why: cutAgentWordsWithoutKeys(ending.why) };
  }
}

async function requestAnalysis<Read>(
  app: Application,
  project: ProjectConfig,
  { stream, id }: PendingEffect,
  effect: AskOfAnalyst,
  question: QuestionToAnalyst<Read>,
): Promise<RunRequest> {
  const workspace = await app.workspaces.locate(project, stream);
  const opening = question.writeBrief(await readWorkForAnalyst(app, project, stream));
  return {
    run: { stream, id },
    purpose: "analyze",
    workspace,
    step: effect.step,
    attempt: effect.attempt,
    route: effect.route,
    instructions: effect.instructions,
    ...briefSessionThatOnlyReads(opening, effect),
    limits: limitsOf(app),
    ...isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: question.jsonSchema,
  };
}

export async function askAnalyst<Read>(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: AskOfAnalyst,
  question: QuestionToAnalyst<Read>,
): Promise<Answer> {
  const report = await reportOf(app, pending, () => requestAnalysis(app, project, pending, effect, question));
  const outcome = analysisOutcomeOf(app, question, report.ending);
  return { type: "ReportAnalysis", outcome, usage: report.usage, ...nameSessionCutShort(report) };
}

export function carryOutAnalysis(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: Extract<Effect, { kind: "AnalyzeSpending" }>,
): Promise<Answer> {
  return askAnalyst(app, project, pending, effect, {
    writeBrief: (work) => analystBriefOf({ ...effect, work }),
    jsonSchema: canAnalystGoOn(effect) ? ANALYST_JSON_SCHEMA : ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
    answerSchema: AnalystAnswerSchema,
    describeOutcome: outcomeOfAnalysis,
  });
}
