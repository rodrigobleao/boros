import { describe, expect, it } from "vitest";
import type { LeftByWork } from "../agent/work.ts";
import type { UnderWay, Work } from "../ports.ts";
import { TEXT_WITH_MARK } from "./printed-keys.ts";

export type ProcessLeftRunning = {
  isRunning(): boolean | Promise<boolean>;
  untilGone(): Promise<void>;
};

export type WayToLoseStart = "exits_with_code" | "killed_by_signal" | "ends_with_no_boros";

export const EXIT_CODE_OF_LOST_START = 1;

export type WorkThatLeavesProcesses = {
  readonly underWay: UnderWay;
  start(work: Work): Promise<void>;
  again(): UnderWay | Promise<UnderWay>;
  startThatLeavesProcess(work: Work): Promise<ProcessLeftRunning>;
  killWithNobodyWaiting(work: Work): Promise<void>;
  loseStartThatPrintsKey(work: Work, way: WayToLoseStart): Promise<void>;
  startProcessOfNoJob(): Promise<ProcessLeftRunning>;
  makeImpossibleToEnd(work: Work): Promise<void>;
  leaveFromTwoGatesAndProbe(round: Work): Promise<void>;
  askRoundForOtherGates(round: Work): Promise<void>;
  leaveUnderNamesOfNoStream(): Promise<ProcessLeftRunning[]>;
  hasTemporaryFolder(run: Work): boolean;
};

type Bench = {
  readonly world: () => Promise<WorkThatLeavesProcesses>;
  readonly work: (kind: Work["kind"]) => Work;
};

const NAME_OF_EACH_KIND = [
  ["run", "run"],
  ["round of gates", "gates"],
] as const;

const JOBS_OF_TWO_GATES_AND_PROBE = 3;

const oneEndedAfter = (work: Work) => ({ kind: "ended", work, start: expect.any(String), count: 1 });

const oneLostAfter = (work: Work, facts: object) => ({
  kind: "lost",
  work,
  start: expect.any(String),
  lost: expect.objectContaining(facts),
});

const leftByDeath = (work: Work) => [
  oneLostAfter(work, { ending: { kind: "not_known" } }),
  oneEndedAfter(work),
];

const startsOf = (told: readonly LeftByWork[]) =>
  told.map((each) => (each.kind === "failed" ? each.why : each.start));

function expectToldInAnyOrder(told: readonly LeftByWork[], expected: readonly unknown[]): void {
  expect(told).toHaveLength(expected.length);
  expect(told).toEqual(expect.arrayContaining([...expected]));
}

async function leaveAndKill(world: WorkThatLeavesProcesses, work: Work): Promise<ProcessLeftRunning> {
  const left = await world.startThatLeavesProcess(work);
  await world.killWithNobodyWaiting(work);
  expect(await left.isRunning()).toBe(true);
  return left;
}

function describeWhatOneKindLeft(name: string, kind: Work["kind"], { world, work }: Bench): void {
  it(`ends what a ${name} left when it was killed with nobody waiting, and answers one, when a boros that starts again is asked`, async () => {
    const bench = await world();
    const over = work(kind);
    const left = await leaveAndKill(bench, over);

    const next = await bench.again();
    expectToldInAnyOrder(await next.endProcessesLeftByEndedWork(), leftByDeath(over));
    await left.untilGone();
  });

  it(`leaves alone a ${name} under way with the process it started, and a process of no job`, async () => {
    const bench = await world();
    const live = work(kind);
    const over = work(kind);
    const stay = [await bench.startThatLeavesProcess(live), await bench.startProcessOfNoJob()];
    const left = await leaveAndKill(bench, over);

    expectToldInAnyOrder(await bench.underWay.endProcessesLeftByEndedWork(), leftByDeath(over));
    await left.untilGone();
    for (const each of stay) expect(await each.isRunning()).toBe(true);
    expect(await bench.underWay.list()).toEqual([live]);
    expect(await bench.underWay.processesEndedAfterWork(live)).toEqual([]);
  });

  it(`answers the same when asked twice what a ${name} left, of all work or of it alone, also to a boros that starts again`, async () => {
    const bench = await world();
    const over = work(kind);
    await leaveAndKill(bench, over);

    const told = await bench.underWay.endProcessesLeftByEndedWork();
    expectToldInAnyOrder(told, leftByDeath(over));
    for (const asked of [bench.underWay, await bench.again()]) {
      expect(await asked.endProcessesLeftByEndedWork()).toEqual(told);
      expect(await asked.processesEndedAfterWork(over)).toEqual(told);
    }
  });

  it(`ends nothing when asked of one ${name} alone, and tells it from another one and from one of the other kind, which one list answers`, async () => {
    const bench = await world();
    const over = work(kind);
    const another = { kind, ref: { ...over.ref, id: work(kind).ref.id } };
    const ofTheOtherKind = { kind: kind === "run" ? "gates" : "run", ref: over.ref } as const;
    const left = await leaveAndKill(bench, over);
    expect(await bench.underWay.processesEndedAfterWork(over)).toEqual([]);
    expect(await left.isRunning()).toBe(true);

    const all = [over, another, ofTheOtherKind];
    for (const each of [another, ofTheOtherKind]) await leaveAndKill(bench, each);
    expectToldInAnyOrder(await bench.underWay.endProcessesLeftByEndedWork(), all.flatMap(leftByDeath));
    for (const each of all)
      expectToldInAnyOrder(await bench.underWay.processesEndedAfterWork(each), leftByDeath(each));
  });

  it(`answers each start of one ${name} under a text of its own`, async () => {
    const bench = await world();
    const over = work(kind);
    await leaveAndKill(bench, over);
    await leaveAndKill(bench, over);

    const told = await bench.underWay.endProcessesLeftByEndedWork();
    expectToldInAnyOrder(told, [...leftByDeath(over), ...leftByDeath(over)]);
    expect(new Set(startsOf(told)).size).toBe(2);
    expect(await bench.underWay.processesEndedAfterWork(over)).toEqual(told);
  });

  it(`says which ${name} left what could not be ended, and why, and still answers the rest`, async () => {
    const bench = await world();
    const over = work(kind);
    const refused = work(kind);
    const left = await leaveAndKill(bench, over);
    await leaveAndKill(bench, refused);
    await bench.makeImpossibleToEnd(refused);

    const { stream, id } = refused.ref;
    const failed = { kind: "failed", why: expect.stringMatching(new RegExp(`${stream}/${id}.*: .+`)) };
    expectToldInAnyOrder(await bench.underWay.endProcessesLeftByEndedWork(), [...leftByDeath(over), failed]);
    await left.untilGone();
    expect(await bench.underWay.processesEndedAfterWork(refused)).toEqual([failed]);
  });
}

const LIFE_OF_LOST_START = { lastAliveAt: expect.any(Number), ranForMs: expect.any(Number) };

const ENDING_OF_EACH_LOSS = [
  {
    way: "exits_with_code",
    facts: { ending: { kind: "exit_code", exitCode: EXIT_CODE_OF_LOST_START } },
  },
  {
    way: "killed_by_signal",
    facts: { ending: { kind: "signal", signal: "SIGKILL" }, outputEnd: TEXT_WITH_MARK },
  },
  { way: "ends_with_no_boros", facts: { ending: { kind: "not_known" }, outputEnd: TEXT_WITH_MARK } },
] as const;

function describeLostStartsOfOneKind(name: string, kind: Work["kind"], { world, work }: Bench): void {
  it.each(ENDING_OF_EACH_LOSS)(
    `answers once how a ${name} that left no process was lost, with its life and what it printed but for its keys, also to a boros that starts again: $way`,
    async ({ way, facts }) => {
      const bench = await world();
      const over = work(kind);
      await bench.loseStartThatPrintsKey(over, way);

      const told = await bench.underWay.endProcessesLeftByEndedWork();
      expect(told).toEqual([oneLostAfter(over, { ...LIFE_OF_LOST_START, ...facts })]);
      for (const asked of [bench.underWay, await bench.again()]) {
        expect(await asked.endProcessesLeftByEndedWork()).toEqual(told);
        expect(await asked.processesEndedAfterWork(over)).toEqual(told);
      }
    },
  );

  it(`answers each lost start of one ${name} under a text of its own`, async () => {
    const bench = await world();
    const over = work(kind);
    for (const way of ["killed_by_signal", "ends_with_no_boros"] as const)
      await bench.loseStartThatPrintsKey(over, way);

    const told = await bench.underWay.endProcessesLeftByEndedWork();
    expect(told).toEqual([
      oneLostAfter(over, { ending: { kind: "signal", signal: "SIGKILL" } }),
      oneLostAfter(over, { ending: { kind: "not_known" } }),
    ]);
    expect(new Set(startsOf(told)).size).toBe(2);
  });
}

function describeTemporaryFoldersLeft({ world, work }: Bench): void {
  it("takes away the temporary folder of a run that was killed with nobody waiting, and answers the same when a boros that starts again is asked", async () => {
    const bench = await world();
    const over = work("run");
    await leaveAndKill(bench, over);
    expect(bench.hasTemporaryFolder(over)).toBe(true);

    const told = await (await bench.again()).endProcessesLeftByEndedWork();
    expect(bench.hasTemporaryFolder(over)).toBe(false);
    expect(await (await bench.again()).endProcessesLeftByEndedWork()).toEqual(told);
    expect(bench.hasTemporaryFolder(over)).toBe(false);
  });

  it("leaves the temporary folder of a run under way, and takes it away once that run ended", async () => {
    const bench = await world();
    const live = work("run");
    await bench.startThatLeavesProcess(live);
    await bench.underWay.endProcessesLeftByEndedWork();
    expect(bench.hasTemporaryFolder(live)).toBe(true);

    await bench.killWithNobodyWaiting(live);
    await bench.underWay.endProcessesLeftByEndedWork();
    expect(bench.hasTemporaryFolder(live)).toBe(false);
  });

  it("leaves the temporary folder of a run whose processes could not be ended, and takes away that of another", async () => {
    const bench = await world();
    const over = work("run");
    const refused = work("run");
    for (const each of [refused, over]) await leaveAndKill(bench, each);
    await bench.makeImpossibleToEnd(refused);

    await bench.underWay.endProcessesLeftByEndedWork();
    expect([refused, over].map((run) => bench.hasTemporaryFolder(run))).toEqual([true, false]);
  });
}

export function describeWhatEndedWorkLeft(bench: Bench): void {
  const { world, work } = bench;

  describe("asked for what ended work left running", () => {
    for (const [name, kind] of NAME_OF_EACH_KIND) {
      describeWhatOneKindLeft(name, kind, bench);
      describeLostStartsOfOneKind(name, kind, bench);
    }
    describeTemporaryFoldersLeft(bench);

    it("answers nothing for work that left nothing, or that never existed", async () => {
      const { underWay, start } = await world();
      const over = [work("run"), work("gates")];
      for (const each of over) {
        await start(each);
        await underWay.stop(each);
      }
      expect(await underWay.endProcessesLeftByEndedWork()).toEqual([]);
      for (const each of [...over, work("run"), work("gates")])
        expect(await underWay.processesEndedAfterWork(each)).toEqual([]);
    });

    it("answers a round for each of its gates and its probe, whose processes whoever waited for it ended", async () => {
      const bench = await world();
      const round = work("gates");
      await bench.leaveFromTwoGatesAndProbe(round);

      const told = await bench.underWay.processesEndedAfterWork(round);
      expect(told).toEqual(Array.from({ length: JOBS_OF_TWO_GATES_AND_PROBE }, () => oneEndedAfter(round)));
      expect(new Set(startsOf(told)).size).toBe(JOBS_OF_TWO_GATES_AND_PROBE);
      expectToldInAnyOrder(await bench.underWay.endProcessesLeftByEndedWork(), told);
    });

    it("still answers what was ended of a round after the round was asked for other gates", async () => {
      const bench = await world();
      const round = work("gates");
      await bench.leaveFromTwoGatesAndProbe(round);
      const told = await bench.underWay.processesEndedAfterWork(round);

      await bench.askRoundForOtherGates(round);
      expectToldInAnyOrder(await bench.underWay.processesEndedAfterWork(round), told);
      expectToldInAnyOrder(await (await bench.again()).endProcessesLeftByEndedWork(), told);
    });

    it("ends what was left under names that are no stream and effect, and answers it for nobody", async () => {
      const { underWay, leaveUnderNamesOfNoStream } = await world();
      const left = await leaveUnderNamesOfNoStream();
      expect(left).not.toEqual([]);

      expect(await underWay.endProcessesLeftByEndedWork()).toEqual([]);
      for (const each of left) await each.untilGone();
    });
  });
}
