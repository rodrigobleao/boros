import { describe, expect, it } from "vitest";
import { keepOpenTroubles } from "../log/keep-open-troubles.ts";
import { listTroublesToShow } from "../log/open-troubles.ts";
import { subjectThatEnded, subjectThatMayWorkAgain } from "../log/troubles.ts";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP } from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeDisk } from "../testing/disk.ts";
import { FakeWorld, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const CALLS_OF_ONE_STREAM = CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const DISK = subjectThatMayWorkAgain("the disk");
const NOTICE_LOST = subjectThatEnded("the effect of the boros that died");
const STARTED_AGAIN_MS = 9_000;
const UNREAD_DISK = {
  ...DISK,
  words: "The free space of the disk of the data folder could not be read. The volume is away.",
};

function startOfBoros() {
  const disk = new FakeDisk();
  disk.failing = "The volume is away.";
  const kept = { store: new MemoryStore(), world: new FakeWorld(), disk };
  const first = testApplication({ ...kept, clock: handClock() });
  const next = testApplication({
    ...kept,
    clock: handClock(STARTED_AGAIN_MS),
    ids: sequentialIds("next"),
  });
  return { first, next };
}

async function workAndKeepTroubles(app: TestApplication): Promise<void> {
  const keeping = await keepOpenTroubles(app, () => {});
  app.troubles.tell(NOTICE_LOST, ["A notice was given up."]);
  await runUntilIdle(app);
  await keeping.endAfterLastWrite();
}

describe("the process dying while troubles are open", () => {
  it("between the telling of one and its writing leaves it out, and the next boros starts with none and tells what still goes wrong", async () => {
    const { first, next } = startOfBoros();
    const dying = mortal(first, { atCall: 1, moment: "before" });
    await keepOpenTroubles(dying.app, () => {});
    dying.app.troubles.tell(NOTICE_LOST, ["A notice was given up."]);
    await first.store.transaction(() => {});
    await first.store.transaction(() => {});
    expect(await listTroublesToShow(first)).toHaveLength(1);

    dying.app.troubles.tell(DISK, ["Told and not written."]);
    void dying.app.workspaces.trunkHead(TEST_PROJECT);
    await dying.died;
    await dying.atRest();
    expect((await listTroublesToShow(first)).map(({ about }) => about)).toEqual([NOTICE_LOST.about]);

    const keeping = await keepOpenTroubles(next, () => {});
    expect(await listTroublesToShow(next)).toEqual([]);
    await runUntilIdle(next);
    await keeping.endAfterLastWrite();
    expect(await listTroublesToShow(next)).toEqual([{ ...UNREAD_DISK, since: STARTED_AGAIN_MS }]);
  });

  it("dies at every call that the work makes: none is left out", async () => {
    const { first } = startOfBoros();
    await plan(first, stream, oneStep);
    expect(await callsIn(first, workAndKeepTroubles)).toBe(CALLS_OF_ONE_STREAM);
  });

  it.each(everyDeath(CALLS_OF_ONE_STREAM))(
    "at call $atCall, $moment it took effect: the next boros shows what goes wrong now and nothing that the dead one left",
    async (death) => {
      const { first, next } = startOfBoros();
      await plan(first, stream, oneStep);
      const dying = mortal(first, death);
      void workAndKeepTroubles(dying.app);
      await dying.died;
      await dying.atRest();

      const keeping = await keepOpenTroubles(next, () => {});
      await runUntilIdle(next);
      await keeping.endAfterLastWrite();
      expect(await listTroublesToShow(next)).toEqual([{ ...UNREAD_DISK, since: STARTED_AGAIN_MS }]);
      expect((await statusOf(next, stream)).status).toBe("merged");
    },
  );
});
