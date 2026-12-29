import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import { type CommitId, type ParkReason, ParkReasonSchema } from "../../plan/plan.ts";
import type { Policy } from "../../policy/policy.ts";
import { type StreamEvent, StreamEventSchema } from "../../state/events.ts";
import { isUnfinished } from "../../state/state.ts";
import { plan, policy } from "../../testing/arbitraries.ts";
import { inBoros, policyUnderCommit, RULE } from "../../testing/naming-parts.ts";
import { cancel, resume, resumeForNewVersion } from "../../testing/telling.ts";
import { apply, commitNumber, walk } from "../../testing/walk.ts";
import {
  isTakenUpForNewVersion,
  policyAcrossVersions,
  startsOfBoros,
  type TurnUnderCommit,
  walkAcrossVersions,
} from "../../testing/walk-versions.ts";

type Parked = Extract<StreamEvent, { readonly type: "StreamParked" }>;

const WALKS = { numRuns: 300 };

function lastParkIn(turns: readonly TurnUnderCommit[]): { park: Parked; commit: CommitId | undefined } {
  const parks = turns.flatMap(({ events, commit }) =>
    events.flatMap((event) => (event.type === "StreamParked" ? [{ park: event, commit }] : [])),
  );
  const last = parks.at(-1);
  if (last === undefined) throw new Error("A stream was taken up that never stopped.");
  return last;
}

function stopsUnderAnother({ commit, events }: TurnUnderCommit, than: TurnUnderCommit): boolean {
  return commit !== undefined && commit !== than.commit && events.some(({ type }) => type === "StreamParked");
}

async function forEveryTakeUp(
  judge: (takenUp: TurnUnderCommit, before: readonly TurnUnderCommit[], limits: Policy) => void,
): Promise<void> {
  await fc.assert(
    fc.property(plan, policyAcrossVersions, startsOfBoros, (steps, limits, starts) => {
      const turns = walkAcrossVersions(steps, limits, starts);
      turns.forEach((turn, place) => {
        if (isTakenUpForNewVersion(turn)) judge(turn, turns.slice(0, place), limits);
      });
    }),
    WALKS,
  );
}

describe("a stream that is taken up because a new version runs, whatever is asked of it and whichever versions run", () => {
  it("is not taken up twice under one commit with no stop in between under another", async () => {
    await forEveryTakeUp((takenUp, before) => {
      const last = before.findLastIndex(
        (turn) => isTakenUpForNewVersion(turn) && turn.commit === takenUp.commit,
      );
      const since = before.slice(last + 1);
      if (last >= 0) expect(since.some((turn) => stopsUnderAnother(turn, takenUp))).toBe(true);
    });
  });

  it("is never one whose park has its cause in the work, or that stopped for another reason than its spent tries", async () => {
    await forEveryTakeUp((_takenUp, before) => {
      const { park } = lastParkIn(before);
      expect(park.causeLiesIn?.kind).toBe("boros");
      expect(["attempts_exhausted", "review_not_converging"]).toContain(park.reason);
    });
  });

  it("stopped under another commit, and its event says the one that runs and the part that its park named", async () => {
    await forEveryTakeUp(({ commit, events }, before) => {
      const { park, commit: stoppedUnder } = lastParkIn(before);
      expect(stoppedUnder).toBeDefined();
      expect(commit).toBeDefined();
      expect(stoppedUnder).not.toBe(commit);
      const said = events.flatMap((event) => ("newVersion" in event ? [event.newVersion] : []));
      expect(said).toHaveLength(1);
      expect({ kind: "boros", part: said[0]?.part }).toStrictEqual(park.causeLiesIn);
      expect(said[0]?.borosCommit).toBe(commit);
    });
  });

  it("goes on exactly as when its owner takes it up", async () => {
    await forEveryTakeUp((takenUp, _before, limits) => {
      const byOwner = apply(takenUp.before, resume, policyUnderCommit(limits, takenUp.commit));
      expect(takenUp.after).toStrictEqual(byOwner.after);
      expect(takenUp.events).toStrictEqual(
        byOwner.events.map((event) => ({ ...event, newVersion: expect.anything() })),
      );
    });
  });
});

describe("a stream whose park names a part of boros and an earlier version, wherever it stopped", () => {
  const TAKEN_UP_FOR: readonly ParkReason[] = ["attempts_exhausted", "review_not_converging"];
  const PARKS = ParkReasonSchema.options.map((reason) => ({
    reason,
    park: StreamEventSchema.parse({
      type: "StreamParked",
      reason,
      detail: "It stopped.",
      causeLiesIn: inBoros(RULE),
      borosCommit: commitNumber(101),
    }),
  }));
  const choices = fc.array(fc.nat(), { maxLength: 40, size: "max" });

  it("is taken up for a new version only when its tries are spent, for no other reason there is, and never once cancelled", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const now = policyUnderCommit(limits, commitNumber(102));
        const stops = walk(steps, limits, picks, true).map(({ after }) => after);
        for (const { reason, park } of PARKS) {
          for (const stop of stops.filter(isUnfinished)) {
            const parked = evolve(stop, park);
            const isTakenUp = apply(parked, resumeForNewVersion, now).after !== parked;
            expect(isTakenUp, reason).toBe(TAKEN_UP_FOR.includes(reason));
            const cancelled = apply(parked, cancel, limits).after;
            expect(apply(cancelled, resumeForNewVersion, now).after, reason).toBe(cancelled);
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});
