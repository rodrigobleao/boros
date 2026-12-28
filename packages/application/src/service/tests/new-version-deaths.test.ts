import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_STEP,
  CALLS_OF_STARTING_BOROS,
} from "../../testing/calls.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { DONE } from "../../testing/endings.ts";
import { oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import {
  answerNamingRule,
  installVersionsOfBoros,
  RULE_FILE,
  resumptionsOf,
  startBorosAndWork,
  THE_RULE,
} from "../../testing/versions-of-boros.ts";

const other = StreamIdSchema.parse("stream-2");
const streams = [stream, other];

const ONE_READING_OF_GIT_FOR_EACH_VERSION = streams.length;
const TRUNK_ORDERED_AGAIN = 1;
const CALLS_BEHIND_THE_OTHER_STREAM = CALLS_OF_A_LOCAL_ROUND + TRUNK_ORDERED_AGAIN;
const CALLS_OF_THE_NEW_VERSION =
  CALLS_OF_STARTING_BOROS +
  ONE_READING_OF_GIT_FOR_EACH_VERSION +
  streams.length * (CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON) +
  CALLS_BEHIND_THE_OTHER_STREAM;

async function stoppedUnderAVersionEach() {
  const { world, code, processUnder } = installVersionsOfBoros();
  world.onRun = () => answerNamingRule("blocked");
  let version = code.commit({ [RULE_FILE]: "refuse every comment\n", "a.ts": "0\n" });
  const stopUnderNextVersion = async (id: StreamId) => {
    version = code.commit({ [RULE_FILE]: "refuse every comment\n", "a.ts": `${id}\n` }, version);
    const app = processUnder(version);
    await plan(app, id, oneStep);
    await startBorosAndWork(app);
    expect(await statusOf(app, id)).toMatchObject({ status: "parked", borosCommit: version });
  };
  for (const id of streams) await stopUnderNextVersion(id);
  world.onRun = () => DONE;
  const running = code.commit({ [RULE_FILE]: "refuse most comments\n" }, version);
  return { startNewVersion: () => processUnder(running), running };
}

describe("the process dying around the start of a version that changed the part that stopped two streams", () => {
  it("dies at every call that the start and its work make: none is left out", async () => {
    const { startNewVersion } = await stoppedUnderAVersionEach();
    expect(await callsIn(startNewVersion(), startBorosAndWork)).toBe(CALLS_OF_THE_NEW_VERSION);
  });

  it.each(everyDeath(CALLS_OF_THE_NEW_VERSION))(
    "at call $atCall, $moment it took effect: the next start of that version loses no stream and takes none up twice",
    async (death) => {
      const { startNewVersion, running } = await stoppedUnderAVersionEach();
      const dying = mortal(startNewVersion(), death);
      await Promise.race([startBorosAndWork(dying.app), dying.died]);
      await dying.atRest();

      const survivor = startNewVersion();
      await startBorosAndWork(survivor);

      for (const id of streams) {
        expect(await statusOf(survivor, id)).toMatchObject({ status: "merged" });
        expect((await resumptionsOf(survivor, id)).map(({ body }) => body)).toStrictEqual([
          { type: "StreamResumed", newVersion: { borosCommit: running, part: THE_RULE } },
        ]);
      }
    },
  );
});
