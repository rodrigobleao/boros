import type { AnalysisOutcome, Answer, Effect } from "@boros/kernel";
import { cutAgentWordsWithoutKeys } from "../agent/ask-runtime.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { askAnalyst } from "./carry-out-analysis.ts";
import {
  LADDER_END_JSON_SCHEMA,
  LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON,
  type LadderEndAnswer,
  LadderEndAnswerSchema,
} from "./ladder-end-answer.ts";
import { writeLadderEndBrief } from "./ladder-end-brief.ts";

const OUTCOME_OF_ANSWER = {
  go_on: "go_on_anew",
  replan: "replan",
  stop: "stop",
} as const satisfies Record<LadderEndAnswer["answer"], AnalysisOutcome["kind"]>;

export function carryOutLadderEndAnalysis(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: Extract<Effect, { kind: "AnalyzeLadderEnd" }>,
): Promise<Answer> {
  const mayGoOn = effect.goOn === "may_be_answered";
  return askAnalyst(app, project, pending, effect, {
    writeBrief: (work) => writeLadderEndBrief({ ...effect, work }),
    jsonSchema: mayGoOn ? LADDER_END_JSON_SCHEMA : LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON,
    answerSchema: LadderEndAnswerSchema,
    describeOutcome: ({ answer, why }) => ({
      kind: OUTCOME_OF_ANSWER[answer],
      why: cutAgentWordsWithoutKeys(why),
    }),
  });
}
