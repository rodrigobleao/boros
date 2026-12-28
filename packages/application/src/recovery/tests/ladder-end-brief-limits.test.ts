import {
  EffectSchema,
  MAX_CHANGED_PATH_CHARS,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  MAX_GATE_NAME_CHARS,
  MAX_NAMED_CLASHING_PATHS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MAX_STEPS,
  MAX_SUMMARY_CHARS,
} from "@boros/kernel";
import { filled, fullPlanOf } from "@boros/kernel/testing";
import { expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { MAX_INTENT_CHARS } from "../../requests/interview-answer.ts";
import { MAX_ROUND_CHARS } from "../analyst-brief.ts";
import { writeLadderEndBrief } from "../ladder-end-brief.ts";

const MORE_THAN_ARE_TOLD = 30;
const listOf = <Item>(count: number, itemAt: (place: number) => Item) =>
  Array.from({ length: count }, (_, place) => itemAt(place));

const plan = fullPlanOf(MAX_STEPS);
const lastStep = MAX_STEPS - 1;
const intent = filled("Sell books. ", MAX_INTENT_CHARS);
const why = filled("It does not build.", MAX_SUMMARY_CHARS);
const refused = filled("The analyst crashed.", MAX_SUMMARY_CHARS);
const refusal = {
  gate: filled("gate-", MAX_GATE_NAME_CHARS),
  detail: filled("FAIL a.ts", MAX_REMOTE_REFUSAL_DETAIL_CHARS),
};
const findings = listOf(MAX_FINDINGS, (place) => ({
  path: filled(`src/open-${place}-`, MAX_FINDING_PATH_CHARS),
  line: 12,
  problem: filled(`Problem ${place}.`, MAX_FINDING_CHARS),
  evidence: filled(`Evidence ${place}.`, MAX_FINDING_CHARS),
}));
const closed = listOf(MORE_THAN_ARE_TOLD, (place) => ({
  path: filled(`src/closed-${place}-`, MAX_FINDING_PATH_CHARS),
  problem: filled(`Closed problem ${place}.`, MAX_FINDING_CHARS),
}));
const checks = listOf(MORE_THAN_ARE_TOLD, (place) => filled(`check-${place}-`, MAX_GATE_NAME_CHARS));
const refusals = listOf(MORE_THAN_ARE_TOLD, (round) => ({
  kind: "clash",
  step: lastStep,
  lines: listOf(MAX_NAMED_CLASHING_PATHS, (place) =>
    filled(`src/round-${round}-${place}-`, MAX_CHANGED_PATH_CHARS),
  ),
}));
const rounds = listOf(MORE_THAN_ARE_TOLD, (place) => ({
  title: filled(`Round ${place + 1} `, MAX_ROUND_CHARS / 2),
  lines: [filled("It ended.", MAX_ROUND_CHARS)],
}));

it("the largest brief of an analyst at the end of the ladder parses as a run request with the longest plan, the longest history and the longest refusals there can be", () => {
  const effect = EffectSchema.parse({
    kind: "AnalyzeLadderEnd",
    ask: 9,
    step: lastStep,
    attempt: 3,
    ...plan[lastStep],
    intent,
    steps: MAX_STEPS,
    route: { runtime: "fake" },
    feedback: { kind: "run_failed", why },
    moved: { steps: plan.map(({ title }, step) => ({ step, title })), findings: closed, checks, refusals },
    goOn: "may_be_answered",
    refused,
  });
  if (effect.kind !== "AnalyzeLadderEnd") throw new Error(effect.kind);
  const repairedFor = { kind: "review_rejected", findings } as const;
  const work = { plan, isStepStarted: true, isWorkInFolder: true, repairedFor, refusal, rounds };
  const opening = writeLadderEndBrief({ ...effect, work });

  const parts = [
    intent,
    ...plan.map(({ title }, index) => `\n\n${index + 1}. ${title} (done and committed)\n`),
    " older rounds left out, for the newest to fit.\n\n",
    `\n\n${MORE_THAN_ARE_TOLD}. Round ${MORE_THAN_ARE_TOLD} x`,
    ...findings.flatMap(({ path, problem, evidence }) => [`${path}:12: ${problem}`, evidence]),
    `stopped and said: ${why}\n\n`,
    `The end of what it printed:\n${refusal.detail}\n\n`,
    ...plan.map(({ title }, index) => `\n- Step ${index + 1}: ${title}\n`),
    ...closed.slice(-20).map(({ path, problem }) => `\n- ${path}: ${problem}\n`),
    ...checks.slice(-20).map((check) => `\n- ${check}\n`),
    ...listOf(20, (place) => `\n- A clash with the trunk, at step ${MAX_STEPS}: src/round-${place + 10}-0-x`),
    `gave no answer that could be used: ${refused}\n\n`,
    "`go_on`: the step gets its attempts anew",
    "only a person takes it up again.",
  ];
  expect(parts.filter((part) => !opening.includes(part))).toEqual([]);
  expect(opening.length).toBeGreaterThan(130_000);
  expect(RunRequestSchema.unwrap().shape.brief.safeParse({ opening }).error).toBeUndefined();
});
