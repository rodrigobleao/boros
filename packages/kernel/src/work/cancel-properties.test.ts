import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { revisitAt } from "../scheduling/revisit.ts";
import { instant, plan, policy } from "../testing/arbitraries.ts";
import { apply, type Turn, walk } from "../testing/walk.ts";
import type { StreamCommand } from "./commands.ts";
import { decide } from "./decide.ts";
import { evolve } from "./evolve.ts";
import type { StreamState } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/** What whoever cancels says, or nothing: then the stream says that it was cancelled. */
const why = fc.option(fc.string({ minLength: 1, maxLength: 40 }), { nil: undefined });

/** Any wait and any number of times that a policy may give boros to take a stream up again by itself. */
const revisits = fc.record({
  times: fc.integer({ min: 0, max: 5 }),
  afterMinutes: fc.integer({ min: 1, max: 1_440 }),
});

const cancelOf = (words: string | undefined): StreamCommand =>
  words === undefined ? { type: "CancelStream" } : { type: "CancelStream", why: words };

type Parked = Extract<StreamState, { status: "parked" }>;

/**
 * Every parked stream that a walk reached, cancelled: the ones that the walk itself cancelled, and
 * a cancel of each one that it parked for any other reason.
 */
function cancelledIn(turns: readonly Turn[], command: StreamCommand, limits: Policy) {
  return turns.flatMap(({ after }): { parked: Parked; cancel: Turn }[] => {
    if (after.status !== "parked" || after.reason === "cancelled") return [];
    return [{ parked: after, cancel: apply(after, command, limits) }];
  });
}

describe("a parked stream that is cancelled, whatever parked it", () => {
  it("stays where it was, cancelled in the words of the owner, with the record of its change", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, why, (steps, limits, picks, words) => {
        const turns = walk(steps, limits, picks, true);
        for (const { parked, cancel } of cancelledIn(turns, cancelOf(words), limits)) {
          const detail = words ?? "The stream was cancelled.";
          expect(cancel.events).toEqual([{ type: "StreamParked", reason: "cancelled", detail }]);
          expect(cancel.after).toMatchObject({ status: "parked", reason: "cancelled", detail });
          if (cancel.after.status !== "parked") throw new Error("A cancelled stream moved.");
          expect(cancel.after.at).toStrictEqual(parked.at);
          expect(cancel.after.record).toStrictEqual(parked.record);
        }
      }),
    );
  });

  it("is cancelled again with nothing changed, and keeps the first words", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, why, why, (steps, limits, picks, first, second) => {
        const turns = walk(steps, limits, picks, true);
        const again = cancelledIn(turns, cancelOf(first), limits).map(({ cancel }) => cancel.after);
        const byTheWalk = turns.flatMap(({ before, command }) =>
          command.type === "CancelStream" && before.status === "parked" && before.reason === "cancelled"
            ? [before]
            : [],
        );
        for (const state of [...again, ...byTheWalk]) {
          expect(decide(state, cancelOf(second), limits)).toEqual({ ok: true, value: [] });
          expect(apply(state, cancelOf(second), limits).after).toStrictEqual(state);
        }
      }),
    );
  });

  it("is never taken up again by boros, whatever the policy and however many times it was", async () => {
    await fc.assert(
      fc.property(
        plan,
        policy,
        choices,
        revisits,
        instant,
        fc.nat({ max: 9 }),
        (steps, limits, picks, revisit, at, times) => {
          const policyOfRevisits = PolicySchema.parse({ ...limits, revisit });
          const turns = walk(steps, limits, picks, true);
          for (const { cancel } of cancelledIn(turns, cancelOf(undefined), limits)) {
            if (cancel.after.status !== "parked") throw new Error("A cancelled stream moved.");
            const stopped = { reason: cancel.after.reason, at, revisits: times };
            expect(revisitAt(stopped, policyOfRevisits)).toBeUndefined();
          }
        },
      ),
    );
  });

  it("still needs an authorization when its change needed one: resume does not let it in, and nothing authorizes it", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, why, (steps, limits, picks, words) => {
        const turns = walk(steps, limits, picks, true);
        for (const { parked, cancel } of cancelledIn(turns, cancelOf(words), limits)) {
          if (parked.reason !== "needs_authorization") continue;
          const cancelled = cancel.after;
          // A log may hold the same cancel twice: the second is read as the first was.
          const twice = cancel.events.reduce(evolve, cancelled);
          for (const state of [cancelled, apply(cancelled, cancelOf(words), limits).after, twice]) {
            expect(decide(state, { type: "ResumeStream" }, limits)).toEqual({
              ok: false,
              refusal: { reason: "needs_authorization", status: "parked" },
            });
            expect(decide(state, { type: "AuthorizeStream" }, limits)).toEqual({
              ok: false,
              refusal: { reason: "unexpected_command", status: "parked" },
            });
            expect(evolve(state, { type: "StreamResumed" })).toMatchObject({ status: "inconsistent" });
          }
        }
      }),
    );
  });

  it("is taken up again by its owner as it would have been without the cancel", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, why, (steps, limits, picks, words) => {
        const turns = walk(steps, limits, picks, true);
        for (const { parked, cancel } of cancelledIn(turns, cancelOf(words), limits)) {
          const resume = { type: "ResumeStream" } as const;
          const direct = apply(parked, resume, limits);
          const afterCancel = apply(cancel.after, resume, limits);
          expect(afterCancel.events).toEqual(direct.events);
          // A resume that is refused leaves each where it was, and so they differ by the cancel alone.
          if (direct.events.length > 0) expect(afterCancel.after).toStrictEqual(direct.after);
        }
      }),
    );
  });
});
