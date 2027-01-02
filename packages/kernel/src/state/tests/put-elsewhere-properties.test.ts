import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { effectsAfter } from "../../effects/effects.ts";
import { policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { reverifyingOnTop } from "../../testing/both-rounds.ts";
import { cancel, ONE_STEP, told } from "../../testing/telling.ts";
import { askOf, commitNumber, type Turn, walkFrom } from "../../testing/walk.ts";
import { isUnheldRoundBesideChecks } from "../evolution.ts";
import type { StreamState } from "../state.ts";

const ON_TOP = reverifyingOnTop();
const choices = fc.array(fc.nat(), { maxLength: 40, size: "max" });
const drawnTurns = (
  await fc.sample(fc.tuple(policyWithLadderSoonAtItsEnd, choices), { numRuns: 2_500, seed: 3 })
).flatMap(([limits, picks]) => walkFrom(ON_TOP, ONE_STEP, limits, picks, true));

type OnTopTurn = Turn & { readonly before: Extract<StreamState, { status: "reverifying" }> };

const isJudgedOnTop = (turn: Turn): turn is OnTopTurn => turn.before.status === "reverifying";
const turnsOnTop = drawnTurns.filter(isJudgedOnTop);
const answeredByTrunk = turnsOnTop.filter(
  ({ command, events }) => command.type === "ReportIntegration" && events.length > 0,
);

describe("a stream judged on top of what is under it, whatever it was told before", () => {
  it("is put elsewhere and clashes while it waits for its gates and for its checks alone", () => {
    const seen = answeredByTrunk
      .filter(({ before }) => !isUnheldRoundBesideChecks(before))
      .map(({ before, events }) => `${before.awaits}, ${events.map(({ type }) => type).join()}`);
    expect([...new Set(seen)].sort()).toEqual([
      "checks, AnalystAskedAtLadderEnd",
      "checks, ClashJoined",
      "checks, StepRetryGranted",
      "checks, StreamRebased",
      "gates, AnalystAskedAtLadderEnd",
      "gates, ClashJoined",
      "gates, JoiningUndone",
      "gates, StepRetryGranted",
      "gates, StreamRebased",
    ]);
  });

  it("is charged nothing when it is put elsewhere, and has its new head judged by its gates", () => {
    for (const { before, events, after } of answeredByTrunk) {
      const [event] = events;
      if (event?.type !== "StreamRebased") continue;
      const { attempt, spentMicroUsd, reviewRound, feedback, rescued, contender, replans } = before;
      const kept = { attempt, spentMicroUsd, reviewRound, feedback, rescued, contender, replans };
      expect(after).toMatchObject({ ...kept, status: "reverifying", awaits: "gates", head: event.head });
      expect(effectsAfter(before, events).effects).toEqual([
        { kind: "RunGates", purpose: "integration", ask: askOf(after) },
      ]);
    }
  });

  it("takes each such answer once, and can still be ended after it", () => {
    for (const { command, policy, after } of answeredByTrunk) {
      expect(after.status).not.toBe("inconsistent");
      expect(decide(after, command, policy)).toMatchObject({
        ok: false,
        refusal: { reason: "stale_report" },
      });
      const ended = after.status === "integrating" ? { ...cancel, integrationNotBegun: true } : cancel;
      expect(["parked", "stopping"]).toContain(told(policy, after, ended).after.status);
    }
  });

  it("never enters the trunk from there, nor has its last gates asked for by the trunk", () => {
    const outcomes = [{ kind: "merged", commit: commitNumber(1) }, { kind: "gates_next" }] as const;
    for (const { before, policy } of turnsOnTop) {
      for (const outcome of outcomes) {
        const report = { type: "ReportIntegration", ask: before.ask, outcome } as const;
        expect(decide(before, report, policy)).toEqual({
          ok: false,
          refusal: { reason: "stale_report", status: "reverifying" },
        });
      }
    }
  });
});

describe("a stream of a walk that entered the trunk", () => {
  it("entered alone, with others, and with others while the trunk moved past it, and had it read each time", () => {
    const entered = drawnTurns.flatMap(({ events }) =>
      events.flatMap((event) =>
        event.type === "StreamMerged" ? [`${"enteredWith" in event}, ${"trunkMovedTo" in event}`] : [],
      ),
    );
    expect([...new Set(entered)].sort()).toEqual(["false, false", "true, false", "true, true"]);
    const read = drawnTurns.flatMap(({ before, events }) =>
      before.status === "merged" && events.some(({ type }) => type === "TrunkPassed")
        ? ["trunkMovedTo" in before]
        : [],
    );
    expect(new Set(read)).toEqual(new Set([true, false]));
  });
});
