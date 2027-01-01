import { describe, expect, it } from "vitest";
import { type BothRoundsBench, workByHand, workUntilRemoteIsAsked } from "../testing/both-rounds-by-hand.ts";
import { kindsInLogOf } from "../testing/entry-line.ts";
import { letWorkSettle, statusOf, stream, tell, until } from "../testing/requests.ts";
import {
  findUnheldRound,
  giveUpAfterThreeFailures,
  LAST_GATE_COULD_NOT_RUN,
  listPending,
  REMOTE_COULD_NOT_RUN,
} from "../testing/side-left.ts";

describe("a stream that is parked while both sides go on", () => {
  const PARKS = [
    {
      why: "the checks at the remote could not run",
      reason: "could_not_run",
      stops: 1,
      park: async ({ remote }: BothRoundsBench) => remote.answer(1, REMOTE_COULD_NOT_RUN),
      asks: { remote: 2, lastGates: 2 },
    },
    {
      why: "the unheld gates could not run",
      reason: "could_not_run",
      stops: 0,
      park: async ({ lastGates }: BothRoundsBench) => lastGates.answer(1, LAST_GATE_COULD_NOT_RUN),
      asks: { remote: 2, lastGates: 2 },
    },
    {
      why: "the wait for the remote was given up",
      reason: "effect_failed",
      stops: 1,
      park: (work: BothRoundsBench) => giveUpAfterThreeFailures(work, "remote"),
      asks: { remote: 4, lastGates: 2 },
    },
    {
      why: "the unheld gates were given up",
      reason: "effect_failed",
      stops: 0,
      park: (work: BothRoundsBench) => giveUpAfterThreeFailures(work, "lastGates"),
      asks: { remote: 2, lastGates: 4 },
    },
    {
      why: "it was cancelled",
      reason: "cancelled",
      stops: 1,
      park: ({ app }: BothRoundsBench) => tell(app, stream, { type: "CancelStream" }),
      asks: { remote: 2, lastGates: 2 },
    },
  ] as const;

  it.each(PARKS)(
    "waits for neither, and asks for both about the same commit once it is taken up again: $why",
    async ({ reason, stops, park, asks }) => {
      const work = await workUntilRemoteIsAsked();
      const { app, remote, lastGates, working } = work;
      const round = await findUnheldRound(app);
      await park(work);
      await until(async () => (await statusOf(app, stream)).status === "parked");
      await letWorkSettle();
      expect(await statusOf(app, stream)).toMatchObject({ reason });
      expect(await listPending(app)).toEqual([]);
      expect(app.world.stopped.filter(({ kind }) => kind === "gates")).toEqual(stops === 1 ? [round] : []);
      expect(await app.world.list()).toEqual([]);
      remote.answerAllAskedSince(1);
      await working;
      expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason });

      await tell(app, stream, { type: "ResumeStream" });
      const again = workByHand(app);
      await letWorkSettle();
      expect([remote.askedAbout.length, lastGates.askedAbout.length]).toEqual([asks.remote, asks.lastGates]);
      expect(new Set(lastGates.askedAbout).size).toBe(1);
      remote.answer(asks.remote);
      lastGates.answer(asks.lastGates);
      await again.working;
      expect(app.world.trunk).toBe(lastGates.askedAbout[0]);
      expect(await kindsInLogOf(app, stream)).not.toContain("GatesFailed");
    },
  );

  it.each([
    { passed: "remote", left: "lastGates" },
    { passed: "lastGates", left: "remote" },
  ] as const)(
    "asks only for the side that had not passed when it was cancelled: $left",
    async ({ passed, left }) => {
      const work = await workUntilRemoteIsAsked();
      const { app, lookAgain, working } = work;
      work[passed].answer(1);
      await letWorkSettle();
      await tell(app, stream, { type: "CancelStream" });
      await tell(app, stream, { type: "ResumeStream" });
      await lookAgain();
      expect(work[passed].askedAbout).toHaveLength(1);
      expect(work[left].askedAbout).toHaveLength(2);
      work[left].answer(2);
      await until(async () => (await statusOf(app, stream)).status === "merged");
      expect(app.world.trunk).toBe(work.lastGates.askedAbout[0]);
      work[left].answerAllAskedSince(1);
      await working;
    },
  );
});
