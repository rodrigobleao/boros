import type { RunRequest } from "../agent/run-contract.ts";
import { type AnalystAnswer, isGoOnOffered } from "../recovery/analyst-answer.ts";
import { isStopOffered, type LadderEndAnswer } from "../recovery/ladder-end-answer.ts";

export const GO_ON: AnalystAnswer = {
  answer: "go_on",
  forecastUsd: 1_000_000,
  why: "The work is larger than the merged ones, and nothing of it is done again.",
};

const END: AnalystAnswer = { answer: "end", why: "Nothing of the work moved." };

const STOP: LadderEndAnswer = { answer: "stop", why: "No try of the step passed." };

export function answerAsFakeAnalyst({ answer }: RunRequest): AnalystAnswer | LadderEndAnswer {
  if (isStopOffered(answer)) return STOP;
  return isGoOnOffered(answer) ? GO_ON : END;
}
