import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EffectSchema, effectsAfter } from "../effects/effects.ts";
import { MAX_WEB_ADDRESS_CHARS } from "../plan/place.ts";
import { MAX_GATE_NAME_CHARS, MAX_STEPS, MAX_SUMMARY_CHARS, PlanSchema } from "../plan/plan.ts";
import {
  type Feedback,
  MAX_FINDING_CHARS,
  MAX_FINDINGS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  NO_USAGE,
} from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { describeStepFailure } from "../retry/ladder.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { type StreamCommand, StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { carryingEveryPlanWhole, NO_REPLAN_POLICY, policy } from "../testing/arbitraries.ts";
import { atItsLimits, filled, fullPlanOf } from "../testing/limits.ts";
import { apply, askOf, CHANGES, commitNumber, FINDING, lastState, type Turn, walk } from "../testing/walk.ts";

/** Every event of a turn is read again as it was written, and so is every effect that the turn asks for. */
function expectReadable({ before, events }: Turn): void {
  for (const event of events) expect(StreamEventSchema.parse(event)).toEqual(event);
  for (const effect of effectsAfter(before, events).effects) {
    expect(EffectSchema.parse(effect)).toEqual(effect);
  }
}

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const stepCount = fc.integer({ min: 1, max: MAX_STEPS });

const [, , manifest] = CHANGES;

function putManifestAloneAtT2(limits: Policy): Policy {
  return PolicySchema.parse({
    ...limits,
    risk: { ...limits.risk, rules: [{ tier: "T2", paths: ["package.json"] }] },
  });
}

function neverApproved(command: StreamCommand): StreamCommand {
  if (command.type === "ReportChange" && manifest) return { ...command, change: manifest };
  if (command.type !== "ReportReview" || command.outcome.kind !== "approved") return command;
  return { ...command, outcome: { kind: "rejected", findings: [FINDING] } };
}

describe("a stream that is told texts as long as their fields hold", () => {
  it("is told only what a command may say, so that what follows is of commands that exist", async () => {
    await fc.assert(
      fc.property(stepCount, policy, choices, (steps, limits, picks) => {
        for (const { command } of walk(fullPlanOf(steps), limits, picks, true, atItsLimits)) {
          expect(StreamCommandSchema.parse(command)).toEqual(command);
        }
      }),
    );
  });

  it("records only events that are read again as they were written, and asks only for effects that are", async () => {
    await fc.assert(
      fc.property(stepCount, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(fullPlanOf(steps), limits, picks, true, atItsLimits)) expectReadable(turn);
      }),
    );
  });

  it("does so to the end of a change that its reviewer never lets in", async () => {
    const forwards = Array.from({ length: 120 }, () => 0);
    const told = (command: StreamCommand) => atItsLimits(neverApproved(command));
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 }), policy.map(putManifestAloneAtT2), (steps, limits) => {
        const turns = walk(fullPlanOf(steps), carryingEveryPlanWhole(limits), forwards, false, told);
        for (const turn of turns) expectReadable(turn);
        // A policy that wants no review of such a change lets it in.
        expect(["parked", "merged"]).toContain(lastState(turns).status);
      }),
    );
  });

  it("is really told the longest: one character more and the command is refused", () => {
    const rejected = atItsLimits({
      type: "ReportReview",
      ask: 1,
      outcome: { kind: "rejected", findings: [FINDING] },
      usage: NO_USAGE,
    });
    expect(rejected).toMatchObject({ outcome: { findings: { length: MAX_FINDINGS } } });
    const refused = atItsLimits({
      type: "ReportGates",
      ask: 1,
      outcome: { kind: "failed", gate: "tests", detail: "1 failed" },
    });
    expect(refused).toMatchObject({ outcome: { gate: filled("tests", MAX_GATE_NAME_CHARS) } });
    const longer = { ...refused, outcome: { kind: "failed", gate: filled("tests", 61), detail: "1 failed" } };
    expect(StreamCommandSchema.safeParse(refused).success).toBe(true);
    expect(StreamCommandSchema.safeParse(longer).success).toBe(false);
  });

  it("is told the longest address of the earlier run that the trunk stands on, and of none when it ran", () => {
    const read = { type: "ReportTrunk", commit: commitNumber(1), reading: 1 } as const;
    const standingOn = (address: string) =>
      ({ ...read, outcome: { kind: "passed", standsOn: { address, number: 7 } } }) as const;
    const longest = filled("https://forge.test/shop/runs/7?", MAX_WEB_ADDRESS_CHARS);
    const ran = { ...read, outcome: { kind: "passed" } } as const;
    expect(atItsLimits(standingOn("https://forge.test/shop/runs/7"))).toStrictEqual(standingOn(longest));
    expect(atItsLimits(ran)).toStrictEqual(ran);
    expect(StreamCommandSchema.safeParse(standingOn(longest)).success).toBe(true);
    expect(StreamCommandSchema.safeParse(standingOn(`${longest}x`)).success).toBe(false);
  });

  it("is parked with both names of a chain whole, each as long as a name may be", () => {
    const how = "above_tier";
    const chainRoot = { id: StreamIdSchema.parse("orders-table"), how } as const;
    const cameAfter = StreamIdSchema.parse("orders-page");
    const told = atItsLimits({ type: "AfterEnded", cameAfter, how, chainRoot });
    const longestNext = "orders-page".padEnd(64, "x");
    const longestRoot = "orders-table".padEnd(64, "x");
    expect(told).toMatchObject({ cameAfter: longestNext, chainRoot: { id: longestRoot, how } });

    const queued = apply(ABSENT, { type: "OpenStream", intent: "a request" }, NO_REPLAN_POLICY).after;
    const turn = apply(queued, told, NO_REPLAN_POLICY);

    expectReadable(turn);
    expect(turn.events).toMatchObject([
      { type: "StreamParked", cameAfter: longestNext, chainRoot: longestRoot },
    ]);
    expect(StreamIdSchema.safeParse(`${longestRoot}x`).success).toBe(false);
  });

  it("comes after another name than it did with both names whole, each as long as a name may be", () => {
    const replaced = StreamIdSchema.parse("orders-page");
    const replacement = StreamIdSchema.parse("orders-page-again");
    const told = atItsLimits({ type: "ReplaceAfter", replaced, replacement });

    const queued = apply(ABSENT, { type: "OpenStream", intent: "a request" }, NO_REPLAN_POLICY).after;
    const turn = apply(queued, told, NO_REPLAN_POLICY);

    expectReadable(turn);
    expect(turn.events).toEqual([
      {
        type: "AfterReplaced",
        replaced: "orders-page".padEnd(64, "x"),
        replacement: "orders-page-again".padEnd(64, "x"),
      },
    ]);
  });
});

/** Two rounds of review and a rescue, no new plan: the third review that sends the change back parks the stream. */
const TWO_ROUNDS = PolicySchema.parse({
  ...NO_REPLAN_POLICY,
  routes: { ...NO_REPLAN_POLICY.routes, rescue: { runtime: "scripted", model: "large" } },
});

const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);

/** A stream of one step whose change waits for its review, under a policy of two rounds and a rescue. */
function inReview(): StreamState {
  const tell = (state: StreamState, command: Parameters<typeof apply>[1]) =>
    apply(state, command, TWO_ROUNDS).after;
  let state = tell(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan });
  state = tell(state, { type: "StartWork" });
  const done = { kind: "succeeded", summary: "done" } as const;
  state = tell(state, { type: "ReportRun", ask: askOf(state), outcome: done, usage: NO_USAGE });
  state = tell(state, { type: "ReportGates", ask: askOf(state), outcome: { kind: "passed" } });
  state = tell(state, { type: "ReportSeal", ask: askOf(state), commit: commitNumber(1) });
  return tell(state, {
    type: "ReportChange",
    ask: askOf(state),
    change: manifest ?? { paths: [], lines: 0 },
  });
}

/** The work goes back to an agent, which answers the review, and the change is looked at again. */
function repaired(state: StreamState, turn: number): StreamState {
  const tell = (from: StreamState, command: Parameters<typeof apply>[1]) =>
    apply(from, command, TWO_ROUNDS).after;
  let next = tell(state, { type: "StartWork" });
  const done = { kind: "succeeded", summary: "done" } as const;
  next = tell(next, { type: "ReportRun", ask: askOf(next), outcome: done, usage: NO_USAGE });
  next = tell(next, { type: "ReportGates", ask: askOf(next), outcome: { kind: "passed" } });
  next = tell(next, { type: "ReportSeal", ask: askOf(next), commit: commitNumber(turn) });
  return tell(next, {
    type: "ReportChange",
    ask: askOf(next),
    change: manifest ?? { paths: [], lines: 0 },
  });
}

describe("a stream whose reviews do not converge, when the first problem is as long as a problem may be", () => {
  const problem = filled("The price is rounded before the discount.", MAX_FINDING_CHARS);
  const findings = [{ ...FINDING, problem }];
  const sentBack = (state: StreamState) =>
    apply(
      state,
      { type: "ReportReview", ask: askOf(state), outcome: { kind: "rejected", findings }, usage: NO_USAGE },
      TWO_ROUNDS,
    );

  it("is parked with a detail that an event holds: the start of what it would say, and no more", () => {
    const second = sentBack(repaired(sentBack(inReview()).after, 2));
    const third = sentBack(repaired(second.after, 3));
    const whole = `The review still finds problems. The first one: ${problem}`;
    expect(third.events).toEqual([
      { type: "ReviewRejected", round: 3, findings, usage: NO_USAGE },
      {
        type: "StreamParked",
        reason: "review_not_converging",
        detail: whole.slice(0, MAX_SUMMARY_CHARS),
        causeLiesIn: { kind: "work" },
      },
    ]);
    expect(third.after).toMatchObject({ status: "parked", reason: "review_not_converging" });
    for (const event of third.events) expect(StreamEventSchema.safeParse(event).success).toBe(true);
  });

  it("says a short problem whole", () => {
    const short: Feedback = { kind: "review_rejected", findings: [FINDING] };
    expect(describeStepFailure(short)).toBe(
      `The review still finds problems. The first one: ${FINDING.problem}`,
    );
    expect(describeStepFailure({ kind: "review_rejected", findings })).toHaveLength(MAX_SUMMARY_CHARS);
  });
});

describe.each([
  { kind: "gate_failed", sentence: "The gate mutation failed." },
  {
    kind: "broken_after_rebase",
    sentence: "The gate mutation refused the stream once it was put on top of the trunk.",
  },
] as const)("a stream parked by $kind", ({ kind, sentence }) => {
  it.each([
    ["nothing", ""],
    ["a line", "2 mutants survived in src/price.ts."],
    ["several lines", "\nFAIL src/price.test.ts\n  expected 12\nexit code 1\n"],
    [
      "as much as a refusal may hold",
      filled("Survived: src/price.ts:12 condition turned around.", MAX_REMOTE_REFUSAL_DETAIL_CHARS),
    ],
  ])("says only the sentence that names the gate when the gate printed %s", (_what, detail) => {
    expect(describeStepFailure({ kind, gate: "mutation", detail })).toBe(sentence);
  });

  it("fits in what an event holds with the longest name that a gate may have", () => {
    const gate = "g".repeat(MAX_GATE_NAME_CHARS);
    const said = describeStepFailure({ kind, gate, detail: "1 failed" });
    expect(said).toBe(sentence.replace("mutation", gate));
    expect(said.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
  });
});
