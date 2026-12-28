import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import type { FakeEnding } from "../../testing/endings.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  basesOfRuns,
  EVERY_CHANGE_IS_READ,
  FILE_THAT_ENTERED,
  letFileEnterTrunkOnce,
  priceRounded,
  refuseFirstReading,
  replantings,
  routeThatNeedsTheTrunk,
  runsOfSteps,
} from "../../testing/newer-trunk.ts";
import { oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";

const TRUNK_AT_THE_START = "0000000000000000000000000000000000000000";
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };

const FOUND_BY_THE_REVIEW = [
  "1. docs/routes.md:8: The table of routes does not name the route of refunds.",
  "   What shows it: main holds src/routes/refunds.ts since this change started.",
  "2. src/model.ts: The price is rounded too early.",
  "   What shows it: priceOf(10.05, 0.5) gives 5.03.",
  "Fix each one, in every place where the same mistake appears and not only where it was shown, or say in your report why it is not a problem.",
].join("\n");
const MOVED = "The trunk took other work since, and the repair of a problem above needs what it holds now.";
const PUT_ON_THE_TRUNK = "The work is in this folder, put on top of the trunk as it is now.";

function briefOfLastRun(app: TestApplication) {
  return runsOfSteps(app).at(-1)?.brief ?? { opening: "" };
}

describe("a run that goes on after the one that was put on the newer trunk", () => {
  const NOTES = "src/notes.ts";
  const NO_TURN = { turns: 0 };

  async function secondRunEnds(ending: FakeEnding, usage = {}) {
    const clock = handClock();
    const app = testApplication({ policy: EVERY_CHANGE_IS_READ, clock });
    const { usage: usual } = app.world;
    const notesAtStart: (string | undefined)[] = [];
    app.world.onRun = ({ workspace }) => {
      notesAtStart.push(app.world.memory.read(workspace.path, NOTES));
      const isSecond = notesAtStart.length === 2;
      app.world.usage = isSecond ? { ...usual, ...usage } : usual;
      if (!isSecond) return DONE;
      app.world.memory.write(workspace.path, NOTES, "half of the repair\n");
      letFileEnterTrunkOnce(app.world, "src/routes/later.ts");
      return ending;
    };
    refuseFirstReading(app.world, [routeThatNeedsTheTrunk, priceRounded], FILE_THAT_ENTERED);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    if ((await statusOf(app, stream)).status === "parked") {
      await tell(app, stream, { type: "ResumeStream" });
    }
    clock.advance(1_000 * 60_000);
    await runUntilIdle(app);
    return { app, notesAtStart, bases: await basesOfRuns(app) };
  }

  it.each<[string, FakeEnding]>([
    ["was cut short", { kind: "postponed", why: "Out of quota." }],
    [
      "something outside stopped",
      { kind: "answered", answer: { status: "outside", summary: "The disk is full." } },
    ],
  ])(
    "keeps what is in the folder when that one %s, also once the trunk moved again",
    async (_how, ending) => {
      const { app, notesAtStart, bases } = await secondRunEnds(ending);

      expect(replantings(app)).toEqual(["replant stream-1"]);
      expect(notesAtStart).toEqual([undefined, undefined, "half of the repair\n"]);
      expect(bases[1]).not.toBe(TRUNK_AT_THE_START);
      expect(bases[2]).toBe(bases[1]);
      expect(briefOfLastRun(app).opening).toContain(
        `${FOUND_BY_THE_REVIEW}\n${MOVED}\n${PUT_ON_THE_TRUNK}\n\n`,
      );
      expect((await statusOf(app, stream)).status).toBe("merged");
    },
  );

  it("is put on the trunk of that moment when that one ended before its agent had a turn, and is told all of it", async () => {
    const { app, notesAtStart, bases } = await secondRunEnds({ kind: "failed", why: "No key." }, NO_TURN);

    expect(replantings(app)).toEqual(["replant stream-1", "replant stream-1"]);
    expect(notesAtStart).toEqual([undefined, undefined, undefined]);
    expect(new Set(bases).size).toBe(3);
    expect(briefOfLastRun(app).opening).toContain(
      `${FOUND_BY_THE_REVIEW}\n${MOVED}\n${PUT_ON_THE_TRUNK}\n\n`,
    );
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
