import { type AnalystAnswer, isGoOnOffered } from "../analyst-answer.ts";
import type { RunRequest } from "../run-contract.ts";

export const GO_ON: AnalystAnswer = {
  answer: "go_on",
  forecastUsd: 1_000_000,
  why: "The work is larger than the merged ones, and nothing of it is done again.",
};

const END: AnalystAnswer = { answer: "end", why: "Nothing of the work moved." };

export function goOnWhenOffered({ answer }: RunRequest): AnalystAnswer {
  return isGoOnOffered(answer) ? GO_ON : END;
}
