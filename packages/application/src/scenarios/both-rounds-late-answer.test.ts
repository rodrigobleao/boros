import type { GateOutcome } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  type BothRoundsBench,
  holdRunsFromNowOn,
  LAST_GATE_REFUSES,
  letStreamEnter,
  PASSED,
  REMOTE_REFUSES_FOR_GOOD,
  workUntilRemoteIsAsked,
} from "../testing/both-rounds-by-hand.ts";
import { historyOf, letWorkSettle, statusOf, stream, until } from "../testing/requests.ts";
import {
  LAST_GATE_COULD_NOT_RUN,
  makeDeafToStops,
  REFUSALS,
  REMOTE_COULD_NOT_RUN,
  readWhatWorkLeaves,
  WORDS_TOLD,
} from "../testing/side-left.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const MARK_OF_AGENT_THAT_BEGAN = { retryAt: 0 };

describe("the answer of the side that was left", () => {
  const ANSWERS: readonly { readonly says: string; readonly outcome: GateOutcome | undefined }[] = [
    { says: "it passed", outcome: PASSED },
    { says: "it refused", outcome: REMOTE_REFUSES_FOR_GOOD },
    { says: "it could not run", outcome: REMOTE_COULD_NOT_RUN },
    { says: "it failed", outcome: undefined },
  ];
  const answerWith = (work: BothRoundsBench, side: "remote" | "lastGates", outcome?: GateOutcome) =>
    outcome === undefined ? work[side].fail(1) : work[side].answer(1, outcome);

  it.each(ANSWERS)(
    "changes nothing during the next run, when the remote says that $says",
    async ({ outcome }) => {
      const troubles = new RecordedTroubles();
      const work = await workUntilRemoteIsAsked({ troubles });
      const { app, lastGates } = work;
      const { listRunsHeld } = holdRunsFromNowOn(app);
      lastGates.answer(1, REFUSALS.lastGates);
      await until(() => listRunsHeld().length === 1);
      await letWorkSettle();
      const before = await readWhatWorkLeaves(app, troubles);

      answerWith(work, "remote", outcome);
      await letWorkSettle();
      const after = await readWhatWorkLeaves(app, troubles);
      expect({ ...after, troubles: after.troubles.filter(({ wrong }) => wrong.length > 0) }).toEqual({
        ...before,
        troubles: [],
      });
      const { head } = app.world.memory.branchOf(stream);
      expect(app.world.memory.passedFiles.isSameAsPassedFiles(stream, head)).toBe(false);
    },
  );

  it.each(ANSWERS)(
    "changes nothing after the stream entered, when the remote says that $says",
    async ({ outcome }) => {
      const troubles = new RecordedTroubles();
      const work = await workUntilRemoteIsAsked({ troubles });
      const { app, lastGates, working } = work;
      lastGates.answer(1, REFUSALS.lastGates);
      await letStreamEnter(work, { remote: 2, lastGates: 2 });
      await letWorkSettle();
      const before = await readWhatWorkLeaves(app, troubles);

      answerWith(work, "remote", outcome);
      await working;
      expect(await readWhatWorkLeaves(app, troubles)).toMatchObject({
        events: before.events,
        pending: [],
        stops: [],
        checksOnTrunk: [],
      });
      expect(troubles.told.filter(({ wrong }) => wrong.length > 0)).toEqual([]);
    },
  );

  it.each([
    { says: "they passed", outcome: PASSED },
    { says: "they refused", outcome: LAST_GATE_REFUSES },
    { says: "they could not run", outcome: LAST_GATE_COULD_NOT_RUN },
    { says: "they failed", outcome: undefined },
  ])(
    "changes nothing when the unheld gates end by themselves at that moment and say that $says",
    async ({ outcome }) => {
      const troubles = new RecordedTroubles();
      const work = await workUntilRemoteIsAsked({ troubles });
      const { app, remote } = work;
      const told = makeDeafToStops(app);
      const { listRunsHeld } = holdRunsFromNowOn(app);
      remote.answer(1, REFUSALS.remote);
      await until(() => told.length === 1);
      await work.lookAgain();
      const before = await readWhatWorkLeaves(app, troubles);

      answerWith(work, "lastGates", outcome);
      await until(() => listRunsHeld().length === 1);
      const { events, pending, stops } = await readWhatWorkLeaves(app, troubles);
      expect({ events, pending, stops }).toEqual({
        events: before.events,
        pending: before.pending.map((nextRun) => ({ ...nextRun, ...MARK_OF_AGENT_THAT_BEGAN })),
        stops: [],
      });
      expect(troubles.told.filter(({ wrong }) => wrong.length > 0)).toEqual([]);
    },
  );

  it.each([
    { first: "remote", late: "lastGates" },
    { first: "lastGates", late: "remote" },
  ] as const)(
    "spends no second attempt when both refuse, and the words are of the first: $first",
    async ({ first, late }) => {
      const work = await workUntilRemoteIsAsked();
      const { app } = work;
      makeDeafToStops(app);
      const { listRunsHeld } = holdRunsFromNowOn(app);
      work[first].answer(1, REFUSALS[first]);
      await letWorkSettle();
      work[late].answer(1, REFUSALS[late]);
      await until(() => listRunsHeld().length === 1);
      await letWorkSettle();
      expect(await statusOf(app, stream)).toMatchObject({ attempt: 2, feedback: WORDS_TOLD[first] });
      const refusals = (await historyOf(app, stream)).filter(({ body }) => body.type === "GatesFailed");
      expect(refusals).toHaveLength(1);
      expect(listRunsHeld()).toHaveLength(1);
    },
  );
});
