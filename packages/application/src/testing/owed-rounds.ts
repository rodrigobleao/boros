import { type GateOutcome, type Policy, PolicySchema } from "@boros/kernel";
import { runUntilIdle } from "../service/run.ts";
import {
  benchWithEntryGate,
  type EntryBench,
  PROJECT_WITH_ENTRY_GATE,
  READ_BY_A_REVIEWER,
} from "./entry-gates.ts";
import type { TestApplication, testApplication } from "./fakes.ts";
import { historyOf, oneStep, plan, stream } from "./requests.ts";
import { mendWithTestsAlone, nameWrongChangesIn } from "./short-mends.ts";

export const SHORT_MENDS_BEFORE_ENTRY_GATE = nameWrongChangesIn(PROJECT_WITH_ENTRY_GATE);

export const SHORT_MENDS_LET_IN: Policy = PolicySchema.parse({
  ...READ_BY_A_REVIEWER,
  maxAttemptsPerStep: 5,
  gates: { rerunsOnFailure: 0, shortMendLines: 3 },
});

export const REFUSED_OVER_ONE_LINE: Extract<GateOutcome, { kind: "failed" }> = {
  kind: "failed",
  gate: "mutation",
  detail: "1 went unnoticed.",
  unnoticedChanges: {
    kind: "lines",
    lines: [{ path: "src/other.ts", line: 1, wrong: "`round();` left out" }],
  },
};

export function answerQuestionsInOrder(
  { app, checks }: Pick<EntryBench, "app" | "checks">,
  answers: readonly GateOutcome[],
): void {
  checks.onChecks = () => {
    app.world.log.push("remote");
    return answers[checks.judged.length - 1] ?? { kind: "passed" };
  };
}

export function benchWithShortMend(
  laterAnswers: readonly GateOutcome[] = [],
  more: Parameters<typeof testApplication>[0] = {},
): EntryBench {
  const bench = benchWithEntryGate([], {
    policy: SHORT_MENDS_LET_IN,
    project: SHORT_MENDS_BEFORE_ENTRY_GATE,
    ...more,
  });
  mendWithTestsAlone(bench.app.world);
  answerQuestionsInOrder(bench, [REFUSED_OVER_ONE_LINE, ...laterAnswers]);
  return bench;
}

export async function workOnStream(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

export async function bodiesOfStream(app: TestApplication) {
  return (await historyOf(app, stream)).map(({ body }) => body);
}
