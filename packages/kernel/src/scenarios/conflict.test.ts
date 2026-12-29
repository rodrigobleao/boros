import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { FeedbackSchema } from "../plan/run.ts";
import { PolicySchema } from "../policy/policy.ts";
import { StreamEventSchema } from "../state/events.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  effectsOfTurn,
  ran,
  resume,
  reviewing,
  SEALED,
  saidStop,
  start,
  told,
} from "../testing/telling.ts";
import { type Turn, walk } from "../testing/walk.ts";

const conflict = { type: "ReportIntegration", ask: 0, outcome: { kind: "conflict" } };
const FEEDBACK = { kind: "conflict" } as const;
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/** Whether a turn is the trunk answering that the stream clashes with it. */
function clashed({ before, command, events }: Turn): boolean {
  // A report that names another ask is not heard, and changes nothing.
  if (before.status !== "integrating" || command.type !== "ReportIntegration") return false;
  return command.outcome.kind === "conflict" && events.length > 0;
}

/** A stream that was read and approved, and that the trunk is asked to take. */
const integrating = (limits = TEST_POLICY) => told(limits, reviewing(limits), approved).after;

describe("a stream that changes the same lines as work that entered the trunk first", () => {
  it("goes back to an agent, with the next attempt of its last step and what it had", () => {
    const before = integrating();
    if (before.status !== "integrating") throw new Error(before.status);
    const turn = told(TEST_POLICY, before, conflict);

    expect(turn.events).toEqual([
      {
        type: "StepRetryGranted",
        step: before.step,
        attempt: before.attempt + 1,
        feedback: FEEDBACK,
        rescue: false,
        clean: false,
        newSession: false,
      },
    ]);
    expect(turn.after).toMatchObject({
      status: "ready",
      step: before.step,
      attempt: before.attempt + 1,
      feedback: FEEDBACK,
      intent: before.intent,
      plan: before.plan,
      spentMicroUsd: before.spentMicroUsd,
      session: before.session,
      reviewRound: 0,
    });
    expect(before.reviewRound).toBeGreaterThan(0);
  });

  it("is run again as work that goes on, so the agent finds what it did", () => {
    const again = told(TEST_POLICY, integrating(), conflict, start);
    expect(effectsOfTurn(again)).toMatchObject([
      { kind: "ExecuteRun", continues: { feedback: FEEDBACK, interrupted: false } },
    ]);
  });

  it("keeps what its review cost, which the stream had spent when the trunk was asked", () => {
    const read = reviewing();
    const taken = told(TEST_POLICY, read, approved);
    if (read.status !== "reviewing" || taken.after.status !== "integrating") throw new Error("not there");
    const cost = approved.usage.costMicroUsd;
    expect(taken.after.spentMicroUsd).toBe(read.spentMicroUsd + cost);
  });

  it("asks its analyst when its step has no attempt left and there is no rescue, and stops with why when told to", () => {
    const once = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const turn = told(once, integrating(once), conflict);
    expect(turn.events).toEqual([
      { type: "AnalystAskedAtLadderEnd", step: 0, feedback: FEEDBACK, route: { runtime: "scripted" } },
    ]);
    const stopped = told(once, turn.after, saidStop);
    expect(stopped.after).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: saidStop.outcome.why,
      at: { status: "integrating" },
    });
    const resumed = told(once, stopped.after, resume);
    expect(resumed.after).toMatchObject({
      status: "ready",
      attempt: 1,
      feedback: FEEDBACK,
      interrupted: false,
    });
  });

  it("is asked of the trunk again as it was, when it stopped there for a reason that is not in its work", () => {
    const failed = { type: "ReportEffectFailure", ask: 0, why: "The remote did not answer." };
    const before = integrating();
    const stopped = told(TEST_POLICY, before, failed);
    expect(stopped.after).toMatchObject({ status: "parked", reason: "effect_failed" });
    const again = told(TEST_POLICY, stopped.after, resume);
    expect(again.after).toMatchObject({ status: "integrating", feedback: undefined });
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "Integrate" }]);
  });

  it("is an event that the log takes and gives back, with what the next run answers", () => {
    const granted = { type: "StepRetryGranted", step: 0, attempt: 2, feedback: FEEDBACK, rescue: false };
    expect(StreamEventSchema.parse(granted)).toEqual({ ...granted, clean: false, newSession: false });
    expect(FeedbackSchema.safeParse({ kind: "clash" }).success).toBe(false);
  });

  it("is not a stream that the log can send back from where no work was judged", () => {
    const granted = {
      type: "StepRetryGranted",
      step: 0,
      attempt: 2,
      feedback: FEEDBACK,
      rescue: false,
      clean: false,
      newSession: false,
    } as const;
    const sealing = told(TEST_POLICY, reviewing(), approved).before;
    expect(evolve(sealing, granted).status).toBe("ready");
    expect(
      evolve({ status: "merged", commit: SEALED, trunk: { kind: "asked", reading: 1 } }, granted),
    ).toEqual({
      status: "inconsistent",
      event: "StepRetryGranted",
      previous: "merged",
    });
  });

  it("goes its whole way again after the agent answered: the gates, the commit and the trunk", () => {
    const answered = told(TEST_POLICY, integrating(), conflict, start, ran);
    expect(answered.after.status).toBe("verifying");
  });

  it("never loses what it spent or where it was, whatever else happens to it", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true).filter(clashed)) {
          const { before, after } = turn;
          if (before.status !== "integrating") throw new Error(before.status);
          expect(["ready", "analyzing"]).toContain(after.status);
          expect(after).toMatchObject({
            intent: before.intent,
            plan: before.plan,
            step: before.step,
            spentMicroUsd: before.spentMicroUsd,
          });
        }
      }),
    );
  });
});
