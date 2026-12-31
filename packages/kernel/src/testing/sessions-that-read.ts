import { NO_USAGE } from "../plan/run.ts";
import { SESSIONS_AT_WORK } from "./invalid-requests.ts";
import { told } from "./telling.ts";
import { instantAt } from "./walk.ts";

export const givePlace = { type: "GivePlace" };
export const COST_MICRO_USD = 70_000;
export const WORKED = { ...NO_USAGE, turns: 3, costMicroUsd: COST_MICRO_USD };
export const UNTIL = instantAt(9);
export const outOfQuota = { kind: "postponed", until: UNTIL, why: "Out of quota." };

const EFFECT_OF_SESSION: Readonly<Record<string, string>> = {
  "a planning": "PlanWork",
  "a diagnosis": "DiagnoseStep",
  "a new plan of what is left": "ReplanWork",
  "an analyst past the forecast": "AnalyzeSpending",
  "an analyst at the end of the ladder": "AnalyzeLadderEnd",
  "a review": "ReviewChange",
};

export const READING = SESSIONS_AT_WORK.filter(({ work }) => work !== "run").map((session) => {
  const { limits, atWork, report } = session;
  const lastWord = (outcome: object, left: object = {}) => ({
    type: report,
    ask: 0,
    outcome,
    usage: WORKED,
    ...left,
  });
  const cutShort = lastWord({ kind: "failed", why: "It was stopped." }, { session: "cut-short" });
  const giving = told(limits, atWork, givePlace).after;
  const gave = told(limits, giving, cutShort).after;
  const where = "step" in atWork ? { step: atWork.step, attempt: atWork.attempt } : {};
  const route = Object(atWork).reviewer ?? Object(atWork).route;
  const kind = EFFECT_OF_SESSION[session.session];
  return { ...session, kind, lastWord, cutShort, giving, gave, where, route };
});
