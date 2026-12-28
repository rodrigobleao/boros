import type { CommitId, IntegrationOutcome, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../../log/history.ts";
import type { WorkStore } from "../../ports.ts";
import type { ProjectConfig } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_STEP,
} from "../../testing/calls.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { sequentialIds, tickingClock } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { entriesInOrder, first, kindsInLogOf, second } from "../../testing/entry-line.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep, plan, statusOf } from "../../testing/requests.ts";

const streams = [first, second];
const REBASED = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS_OF_EACH_STREAM =
  CALLS_OF_A_STEP +
  CALLS_OF_A_REMOTE_PASS +
  REBASED +
  CALLS_OF_A_LOCAL_ROUND +
  CALLS_OF_A_REMOTE_PASS +
  CALLS_FROM_THE_TRUNK_ON +
  TRUNK_READ_AFTER_ENTRY;
const CALLS_OF_BOTH = streams.length * CALLS_OF_EACH_STREAM;

class WorldThatNotesIntegrations extends FakeWorld {
  readonly integrated: StreamId[] = [];

  override async integrate(
    project: ProjectConfig,
    stream: StreamId,
    verified: CommitId,
  ): Promise<IntegrationOutcome> {
    this.integrated.push(stream);
    return super.integrate(project, stream, verified);
  }

  turnsOnTheTrunk(): StreamId[] {
    return this.integrated.filter((stream, index) => stream !== this.integrated[index - 1]);
  }
}

function noteStreamsOnTopOfTrunk(store: WorkStore, seen: Set<string>): WorkStore {
  return {
    transaction: (work) =>
      store.transaction(async (tx) => {
        const answer = await work(tx);
        const states = await Promise.all(streams.map(async (id) => stateOf(await tx.eventsOf(id))));
        const onTop = streams.filter((_, index) => states[index]?.status === "reverifying");
        seen.add(onTop.join(" and "));
        return answer;
      }),
    close: () => store.close(),
  };
}

function outsideWhereTheTrunkMovesOnce() {
  const world = new WorldThatNotesIntegrations();
  const checks = new ChecksWithTrunkReadApart();
  const { repository } = world.memory;
  checks.onChecks = () => {
    if (repository.trunk === FakeWorld.commit(0)) repository.land("notes.txt", "from elsewhere\n");
    return { kind: "passed" };
  };
  const onTopOfTheTrunk = new Set<string>();
  const store = noteStreamsOnTopOfTrunk(new MemoryStore(), onTopOfTheTrunk);
  const parts = { world, checks, store, clock: tickingClock(), project: PROJECT_CHECKED_ONCE_WHOLE };
  return { world, onTopOfTheTrunk, parts };
}

async function deliverBoth(app: TestApplication): Promise<void> {
  for (const id of streams) await plan(app, id, oneStep);
  await runUntilIdle(app);
}

const LOG_OF_A_STREAM_THAT_LIVED = [
  ...["StreamPlanned", "RunStarted", "RunSucceeded", "GatesPassed", "StepSealed"],
  ...["ChecksAwaited", "GatesPassed", "ChangeAssessed"],
  ...["StreamRebased", "ChecksAwaited", "GatesPassed", "StreamMerged", "TrunkPassed"],
];

describe("two streams that are ready to enter at once, the process dying at any call", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const { parts } = outsideWhereTheTrunkMovesOnce();
    const app = testApplication(parts);
    expect(await callsIn(app, deliverBoth)).toBe(CALLS_OF_BOTH);
    for (const id of streams) expect(await kindsInLogOf(app, id)).toEqual(LOG_OF_A_STREAM_THAT_LIVED);
  });

  it.each(everyDeath(CALLS_OF_BOTH))(
    "at call $atCall, $moment it took effect: a new process ends as one that lived, and at no moment are both on top of the trunk",
    async (death) => {
      const { world, onTopOfTheTrunk, parts } = outsideWhereTheTrunkMovesOnce();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([deliverBoth(dying.app), dying.died]);
      await dying.atRest();
      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      for (const id of streams) {
        expect((await statusOf(survivor, id)).status).toBe("merged");
        expect(await kindsInLogOf(survivor, id)).toEqual(LOG_OF_A_STREAM_THAT_LIVED);
      }
      expect(entriesInOrder(survivor).sort()).toEqual(streams);
      expect(world.turnsOnTheTrunk()).toEqual(entriesInOrder(survivor));
      expect(onTopOfTheTrunk).toEqual(new Set(["", first, second]));
    },
  );
});
