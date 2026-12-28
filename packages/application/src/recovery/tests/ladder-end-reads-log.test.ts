import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { stream } from "../../testing/requests.ts";
import { historyOfBodies } from "../../testing/stored.ts";
import { readWorkForAnalyst } from "../analyzed-work.ts";

const usage = { ...NO_USAGE, turns: 1, costMicroUsd: 1 };
const COMMIT = "a".repeat(40);
const route = { runtime: "fake" };
const refusal = { gate: "tests", detail: "src/a.ts:1 expected 2, got 3" };
const planned = {
  type: "StreamPlanned",
  intent: "Sell",
  plan: ["One", "Two"].map((title) => ({ title, instructions: "Do it." })),
};
const doneAt = (step: number) => [
  { type: "RunStarted", step, attempt: 1, route },
  { type: "RunSucceeded", step, attempt: 1, usage, summary: "Done." },
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step, commit: COMMIT },
];
const run = { type: "RunStarted", step: 1, attempt: 1, route };
const gaveUp = { type: "RunFailed", step: 1, attempt: 1, usage, why: "It does not build." };
const succeeded = { type: "RunSucceeded", step: 1, attempt: 1, usage, summary: "Done." };
const refused = { type: "GatesFailed", purpose: "step", ...refusal };
const ofRun = { kind: "run_failed", why: "It does not build." };
const ofGate = { kind: "gate_failed", ...refusal };
const ofChange = { kind: "change_refused", gate: "lint", detail: "src/b.ts:2 unused" };
const assessed = { type: "ChangeAssessed", head: COMMIT, tier: "T1", because: "small", files: 1, lines: 2 };
const askedAbout = (feedback: object) => ({ type: "AnalystAskedAtLadderEnd", step: 1, feedback, route });
const noAnswer = { type: "AnalystFailed", why: "It crashed.", usage };

const TOLD_BELOW = "What it printed is told below, with what is left.";
const RUN_THAT_GAVE_UP = "At a cost of $0.00, it stopped and said: It does not build.";

async function readWorkOf(...bodies: unknown[]) {
  const app = testApplication({});
  const history = historyOfBodies(
    stream,
    [planned, ...bodies].map((body, index): [number, unknown] => [index + 1, body]),
  );
  await app.store.transaction((tx) => tx.append(history));
  app.world.pathsChangedBySeal = async (_project, _stream, ask) => [`src/ask-${ask}.ts`];
  const work = await readWorkForAnalyst(app, TEST_PROJECT, stream);
  return { ...work, lastLine: work.rounds.at(-1)?.lines.at(-1) };
}

const [startedAtTwo, ranAtTwo, passedAtTwo, sealedAtTwo] = doneAt(1);

describe("the work that an analyst reads at the end of the ladder", () => {
  it.each([
    ["a run that gave up", [run, gaveUp], ofRun, { isWorkInFolder: true, lastLine: RUN_THAT_GAVE_UP }],
    [
      "a check that refused the step",
      [run, succeeded, refused],
      ofGate,
      { isWorkInFolder: true, refusal, lastLine: `The check tests refused the work. ${TOLD_BELOW}` },
    ],
    [
      "a diagnosis that gave no cause",
      [
        run,
        gaveUp,
        { type: "DiagnosisStarted", step: 1, feedback: ofRun, route },
        { type: "DiagnosisFailed", step: 1, why: "It crashed.", usage },
      ],
      ofRun,
      { isWorkInFolder: true, lastLine: "At a cost of $0.00, it ended without a cause: It crashed." },
    ],
    [
      "a new plan that did not come",
      [
        run,
        succeeded,
        refused,
        { type: "ReplanningStarted", step: 1, feedback: ofGate, route },
        { type: "ReplanningFailed", why: "It crashed.", usage },
      ],
      ofGate,
      {
        isWorkInFolder: true,
        refusal,
        lastLine: "At a cost of $0.00, it ended without a plan: It crashed.",
      },
    ],
    [
      "a check that refused the whole change",
      [
        startedAtTwo,
        ranAtTwo,
        passedAtTwo,
        sealedAtTwo,
        { type: "ChecksAwaited", purpose: "change" },
        { type: "GatesFailed", purpose: "change", gate: "lint", detail: "src/b.ts:2 unused" },
      ],
      ofChange,
      {
        isStepStarted: false,
        repairedFor: ofChange,
        lastLine: `The check lint refused the work. ${TOLD_BELOW}`,
      },
    ],
    [
      "a clash with the trunk, which no event before the question says",
      [startedAtTwo, ranAtTwo, passedAtTwo, sealedAtTwo, assessed],
      { kind: "conflict" },
      { isStepStarted: false, repairedFor: { kind: "conflict" } },
    ],
  ])(
    "is all of it up to the question, whatever came after, once it was asked after %s",
    async (_what, bodies, feedback, expected) => {
      const work = await readWorkOf(...doneAt(0), ...bodies, askedAbout(feedback), noAnswer);
      expect(work).toMatchObject({
        isStepStarted: true,
        isWorkInFolder: false,
        ...expected,
        plan: planned.plan,
      });
      expect(work.refusal).toEqual("refusal" in expected ? expected.refusal : undefined);
      expect(work.repairedFor).toEqual("repairedFor" in expected ? expected.repairedFor : undefined);
      expect(work.rounds[0]).toEqual({
        title: "A run of step 1 (One), attempt 1, by fake",
        lines: [
          "At a cost of $0.00, it ended its work and said: Done.",
          "Every check passed.",
          `The step was committed as ${COMMIT}, which changed 1 file:\n- src/ask-3.ts`,
        ],
      });
      expect(JSON.stringify(work.rounds)).not.toContain("An analyst");
    },
  );

  it("is why the ladder ended, and not why the change was repaired before, once the trunk is why", async () => {
    const findings = [{ path: "src/a.ts", problem: "The price is lost.", evidence: "Line 3 drops it." }];
    const review = [
      ...doneAt(1),
      { ...assessed, reviewer: route },
      { type: "ReviewRejected", round: 1, findings, usage },
      {
        type: "StepRetryGranted",
        step: 1,
        attempt: 1,
        feedback: { kind: "review_rejected", findings },
      },
    ];
    const repaired = [...doneAt(1), assessed];
    const clashed = await readWorkOf(...doneAt(0), ...review, ...repaired, askedAbout({ kind: "conflict" }));
    expect(clashed.repairedFor).toEqual({ kind: "conflict" });
    const stillOfReview = await readWorkOf(...doneAt(0), ...review, run, gaveUp, askedAbout(ofRun));
    expect(stillOfReview.repairedFor).toEqual({ kind: "review_rejected", findings });
  });

  it("holds the question that was answered before, with its answer, and ends at the last one, of either kind", async () => {
    const goOn = { type: "AnalystSaidGoOnAtLadderEnd", why: "Other lines each time.", usage };
    const before = [...doneAt(0), run, gaveUp, askedAbout(ofRun), noAnswer, goOn];
    const forecast = { costMicroUsd: 1, basis: "policy", streams: 0 };
    const pastForecast = { type: "AnalystAsked", spentMicroUsd: 5, forecast, route };
    const answered = {
      title: "An analyst, asked when step 2 (Two) had used every try",
      lines: [
        "At a cost of $0.00, it gave no answer that could be used: It crashed.",
        "At a cost of $0.00, it gave the step its attempts anew: Other lines each time.",
      ],
    };
    const again = await readWorkOf(...before, run, gaveUp, askedAbout(ofRun), noAnswer);
    expect(again.rounds.slice(2)).toEqual([
      answered,
      { title: "A run of step 2 (Two), attempt 1, by fake", lines: [RUN_THAT_GAVE_UP] },
    ]);
    const ofForecast = await readWorkOf(...before, pastForecast, noAnswer);
    expect(ofForecast.rounds.slice(2)).toEqual([answered]);
    expect(ofForecast.repairedFor).toBeUndefined();
  });

  it("cannot be read from a log in which no analyst was asked", async () => {
    await expect(readWorkOf()).rejects.toThrow("The log of the stream holds no ask of an analyst.");
  });
});
