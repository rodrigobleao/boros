import { describe, expect, it } from "vitest";
import type { LeftByWork } from "../agent/work.ts";
import type { UnderWay, Work } from "../ports.ts";

export type ProcessLeftRunning = {
  isRunning(): boolean | Promise<boolean>;
  untilGone(): Promise<void>;
};

export type WorkThatLeavesProcesses = {
  readonly underWay: UnderWay;
  start(work: Work): Promise<void>;
  again(): UnderWay | Promise<UnderWay>;
  startThatLeavesProcess(work: Work): Promise<ProcessLeftRunning>;
  killWithNobodyWaiting(work: Work): Promise<void>;
  startProcessOfNoJob(): Promise<ProcessLeftRunning>;
  makeImpossibleToEnd(work: Work): Promise<void>;
  leaveFromTwoGatesAndProbe(round: Work): Promise<void>;
  askRoundForOtherGates(round: Work): Promise<void>;
  leaveUnderNamesOfNoStream(): Promise<ProcessLeftRunning[]>;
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

const startsOf = (told: readonly LeftByWork[]) =>
  told.map((each) => (each.kind === "ended" ? each.start : each.why));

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
    expect(await next.endProcessesLeftByEndedWork()).toEqual([oneEndedAfter(over)]);
    await left.untilGone();
  });

  it(`leaves alone a ${name} under way with the process it started, and a process of no job`, async () => {
    const bench = await world();
    const live = work(kind);
    const over = work(kind);
    const stay = [await bench.startThatLeavesProcess(live), await bench.startProcessOfNoJob()];
    const left = await leaveAndKill(bench, over);

    expect(await bench.underWay.endProcessesLeftByEndedWork()).toEqual([oneEndedAfter(over)]);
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
    expect(told).toEqual([oneEndedAfter(over)]);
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
    expectToldInAnyOrder(await bench.underWay.endProcessesLeftByEndedWork(), all.map(oneEndedAfter));
    for (const each of all)
      expect(await bench.underWay.processesEndedAfterWork(each)).toEqual([oneEndedAfter(each)]);
  });

  it(`answers each start of one ${name} under a text of its own`, async () => {
    const bench = await world();
    const over = work(kind);
    await leaveAndKill(bench, over);
    await leaveAndKill(bench, over);

    const told = await bench.underWay.endProcessesLeftByEndedWork();
    expect(told).toEqual([oneEndedAfter(over), oneEndedAfter(over)]);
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
    expectToldInAnyOrder(await bench.underWay.endProcessesLeftByEndedWork(), [oneEndedAfter(over), failed]);
    await left.untilGone();
    expect(await bench.underWay.processesEndedAfterWork(refused)).toEqual([failed]);
  });
}

export function describeWhatEndedWorkLeft(bench: Bench): void {
  const { world, work } = bench;

  describe("asked for what ended work left running", () => {
    for (const [name, kind] of NAME_OF_EACH_KIND) describeWhatOneKindLeft(name, kind, bench);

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
