import { GateNameSchema, type Instant, MINUTES_PER_HOUR, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import { TRUNK_LOOK_INTERVAL_MS } from "../gates/wait-for-trunk.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import { runUntilIdle } from "../service/run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { first, second } from "../testing/entry-line.ts";
import { FakeWorld } from "../testing/fakes.ts";
import { runPastPauses, workOverPausesFor } from "../testing/pauses.ts";
import {
  askForWork,
  BUILD,
  books,
  breakTrunk,
  countRefusals,
  maps,
  openShop,
  workAfter,
} from "../testing/red-trunk.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { recordRoundsReceived } from "../testing/rounds-received.ts";
import {
  CALL_WITHOUT_ANSWER,
  readOnlyPendingEffect,
  shopAtSilentForge,
  shopSilentAt,
  WAITS_FOR_FORGE,
} from "../testing/silent-forge.ts";

const HOUR_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;
const LONGEST_PAUSE_MS = 5 * MS_PER_MINUTE;
const [, WAIT_OF_A_CHANGE, WAIT_AT_THE_ENTRY] = WAITS_FOR_FORGE;

describe("a round that passed while the forge gave no answer and the trunk moved", () => {
  it("is the one judged for a change, and the change enters only once the forge passed it with what the trunk brought", async () => {
    const shop = shopSilentAt(WAIT_OF_A_CHANGE);
    const { app, world, clock, checks } = shop;
    const received = recordRoundsReceived(shop);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const [round] = world.candidates.offered;
    world.memory.repository.land("notes.txt", "from elsewhere\n");
    await workOverPausesFor(app, clock, HOUR_MS);
    checks.answerAgain();
    const asked = checks.judged.length;
    await runPastPauses(app, clock);

    expect(checks.judged[asked]).toBe(round);
    expect([...received.values()].map((commits) => commits.size)).toEqual([1, 1]);
    const ofEntry = world.candidates.offered.at(-1);
    expect(ofEntry && world.memory.trunkFile("notes.txt", ofEntry)).toBe("from elsewhere\n");
    expect(ofEntry && world.memory.repository.holdSameFiles(ofEntry, world.trunk)).toBe(true);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is the one judged at the entry for the first of the line, which then goes on before the one behind", async () => {
    const shop = shopSilentAt(WAIT_AT_THE_ENTRY);
    const { app, world, clock, checks } = shop;
    const received = recordRoundsReceived(shop);
    for (const id of [first, second]) await plan(app, id, oneStep);
    await runUntilIdle(app);
    const round = checks.failedReads[0]?.commit;
    world.memory.repository.land("more.txt", "from elsewhere\n");
    await workOverPausesFor(app, clock, HOUR_MS);
    expect(new Set(checks.failedReads.map(({ commit }) => commit))).toEqual(new Set([round]));
    checks.answerAgain();
    const asked = checks.judged.length;
    await runPastPauses(app, clock);

    expect(checks.judged[asked]).toBe(round);
    for (const commits of received.values()) expect(commits.size).toBe(1);
    const merges = world.log.filter((line) => line.startsWith("merge"));
    expect(merges).toEqual([`merge ${first}`, `merge ${second}`]);
  });
});

describe("the look at what the forge holds for a wait", () => {
  it("sends nothing and asks nothing when it gets no answer, and the wait keeps its place and is tried again", async () => {
    const { app, world, clock, checks } = shopAtSilentForge({ project: PROJECT_CHECKED_ONCE_WHOLE });
    const { findOfferedRound } = world;
    world.findOfferedRound = async () => {
      throw new ForgeGaveNoAnswer(CALL_WITHOUT_ANSWER);
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const before = await historyOf(app, stream);
    await workOverPausesFor(app, clock, HOUR_MS);

    expect(world.candidates.offered).toEqual([]);
    expect(checks.judged).toEqual([]);
    expect(await historyOf(app, stream)).toEqual(before);
    expect(await readOnlyPendingEffect(app)).toMatchObject({
      effect: WAIT_OF_A_CHANGE.effect,
      forgeSilence: { firstFailure: CALL_WITHOUT_ANSWER },
    });

    world.findOfferedRound = findOfferedRound;
    await workOverPausesFor(app, clock, LONGEST_PAUSE_MS);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(world.candidates.offered).toHaveLength(1);
  });
});

describe("a stream whose round stands on a trunk that is red", () => {
  it("leaves a round on a red trunk behind, and sends the candidate on the newer one", async () => {
    const shop = openShop();
    const { app, world } = shop;
    const received = recordRoundsReceived(shop);
    breakTrunk(world);
    await askForWork(app, books, maps);
    const onRed = world.candidates.offered.at(-1);
    const red = world.trunk;
    world.memory.repository.land(BUILD, "works again\n");
    const moved = world.trunk;
    await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);

    const rounds = [...received.values()].map((commits) => [...commits]).find(([one]) => one === onRed);
    const trunksUnder = rounds?.map((commit) => world.memory.repository.forkOf(commit));
    expect(trunksUnder).toEqual([red, moved]);
    expect((await statusOf(app, maps)).status).toBe("merged");
    expect(await countRefusals(app, maps)).toEqual([0]);
  });
});

describe("a round that is looked for after the trunk moved, with a record of the checks on the trunk", () => {
  const LEFT_TRUNK = { trunk: FakeWorld.commit(0) };
  const redSince = (foundAt: Instant) => ({ kind: "red" as const, foundAt, askedAt: foundAt, printed: "" });

  it.each([
    { what: "says the commit under it is red", under: LEFT_TRUNK, kind: "red", commitsSent: 2 },
    { what: "says the check passes there", under: LEFT_TRUNK, kind: "passed", commitsSent: 1 },
    {
      what: "says another commit is red",
      under: { trunk: FakeWorld.commit(0xbad) },
      kind: "red",
      commitsSent: 1,
    },
  ])("gives the forge $commitsSent commits when the record $what", async ({ under, kind, commitsSent }) => {
    const shop = shopSilentAt(WAIT_OF_A_CHANGE);
    const { app, world, clock, store, project } = shop;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await store.transaction((tx) =>
      tx.keepCheckOnTrunk({
        ...(kind === "red" ? redSince(clock.now()) : { kind: "passed" as const }),
        ...originOfProject(project),
        ...under,
        gate: GateNameSchema.parse("verify"),
        timesAsked: 1,
        waiting: [],
        returned: [],
      }),
    );
    world.memory.repository.land("notes.txt", "from elsewhere\n");
    await workOverPausesFor(app, clock, HOUR_MS);
    const sent = [...new Set(world.candidates.offered)];
    expect(sent).toHaveLength(commitsSent);
    const isOnNewTrunk = sent.map((commit) => world.memory.repository.isAncestor(world.trunk, commit));
    expect(isOnNewTrunk).toEqual([false, true].slice(0, commitsSent));
  });
});
