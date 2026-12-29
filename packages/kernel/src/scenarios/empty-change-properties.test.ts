import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Plan } from "../plan/plan.ts";
import { assess, type Change, ChangeSchema, filesOf, isAtLeast } from "../plan/risk.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { reviewerOf } from "../policy/routing.ts";
import type { StreamState } from "../state/state.ts";
import { carryingEveryPlanWhole, plan, policy, withDefaultRules } from "../testing/arbitraries.ts";
import { apply, askOf, CHANGES, FINDING, usageAt, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/** A walk that always takes the answer that moves the stream on, so that it reaches an assessment. */
const FORWARD = Array.from({ length: 40 }, () => 1);

/** What a stream that says the request already holds reports: no file, named or left out. */
const empty = fc
  .record({ lines: fc.nat({ max: 1_000 }), omitted: fc.constant(0) }, { requiredKeys: ["lines"] })
  .map((raw) => ChangeSchema.parse({ ...raw, paths: [] }));

/** A change of at least one file: named, left out, or both. */
const someFiles = fc.oneof(
  fc.constantFrom(...CHANGES),
  fc
    .record({
      paths: fc.array(fc.constantFrom("README.md", "src/a.ts", "package.json", ".env", "AGENTS.md"), {
        maxLength: 4,
      }),
      omitted: fc.nat({ max: 3 }),
      lines: fc.nat({ max: 1_000 }),
    })
    .map((raw) => ChangeSchema.parse(raw))
    .filter((change) => filesOf(change) > 0),
);

/** Policies of every kind, and as many again that review nothing below T3. */
const anyPolicy = fc
  .oneof(
    policy,
    policy.map((limits) => PolicySchema.parse({ ...limits, review: { ...limits.review, fromTier: "T3" } })),
  )
  .map(carryingEveryPlanWhole);

/** Every state of these walks that waits to hear what the stream changed. */
function assessing(steps: Plan, limits: Policy, picks: readonly number[]): StreamState[] {
  const turns = [...walk(steps, limits, FORWARD, false), ...walk(steps, limits, picks, true)];
  return turns.map((turn) => turn.after).filter((state) => state.status === "assessing");
}

const changed = (state: StreamState, change: Change, limits: Policy) =>
  apply(state, { type: "ReportChange", ask: askOf(state), change }, limits);

const rejected = (state: StreamState, limits: Policy) =>
  apply(
    state,
    {
      type: "ReportReview",
      ask: askOf(state),
      outcome: { kind: "rejected", findings: [FINDING] },
      usage: usageAt(1),
    },
    limits,
  );

/** Of the highest tier under the default rules of risk, whatever else the policy says: always read there. */
const SECRET: Change = { paths: [".env.production"], lines: 1 };

describe("a change that changes no file", () => {
  it("is reached by a walk that moves the stream on", async () => {
    await fc.assert(
      fc.property(plan, anyPolicy, (steps, limits) => {
        expect(assessing(steps, limits, []).length).toBeGreaterThan(0);
      }),
    );
  });

  it("goes to a reviewer, whatever its tier and whatever the policy reviews and lets in", async () => {
    await fc.assert(
      fc.property(plan, anyPolicy, choices, empty, (steps, limits, picks, change) => {
        for (const state of assessing(steps, limits, picks)) {
          const turn = changed(state, change, limits);
          expect(turn.events).toMatchObject([
            { type: "ChangeAssessed", files: 0, reviewer: reviewerOf(limits) },
          ]);
          expect(turn.after.status).toBe("reviewing");
        }
      }),
    );
  });

  it("goes back to the one who wrote it when the review rejects it, as a change of some files does", async () => {
    // The rules of risk are fixed at the default ones, under which the change of some files is always read.
    await fc.assert(
      fc.property(plan, anyPolicy.map(withDefaultRules), choices, empty, (steps, limits, picks, change) => {
        for (const state of assessing(steps, limits, picks)) {
          const ofNothing = rejected(changed(state, change, limits).after, limits);
          const ofSome = rejected(changed(state, SECRET, limits).after, limits);
          expect(ofNothing.events[0]).toMatchObject({ type: "ReviewRejected", findings: [FINDING] });
          expect(ofNothing.events).toEqual(ofSome.events);
          expect(ofNothing.after.status).toBe(ofSome.after.status);
        }
      }),
    );
  });
});

describe("a change of at least one file", () => {
  it("goes to a reviewer exactly when its tier is one that the policy reviews, or it was let in and repaired since", async () => {
    await fc.assert(
      fc.property(plan, anyPolicy, choices, someFiles, (steps, limits, picks, change) => {
        const { tier } = assess(change, limits.risk);
        for (const state of assessing(steps, limits, picks)) {
          const [assessed] = changed(state, change, limits).events;
          const letIn = "letIn" in state && state.letIn !== undefined;
          expect(assessed?.type).toBe("ChangeAssessed");
          expect(assessed !== undefined && "reviewer" in assessed).toBe(
            letIn || isAtLeast(tier, limits.review.fromTier),
          );
        }
      }),
    );
  });
});
