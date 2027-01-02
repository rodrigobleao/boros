import { describe, expect, it } from "vitest";
import type { Work } from "../ports.ts";
import type { UnderWayUnderTest } from "./under-way-contract.ts";

type Bench = {
  readonly world: () => Promise<UnderWayUnderTest>;
  readonly work: (kind: Work["kind"]) => Work;
};

const NAME_OF_EACH_KIND = [
  ["run", "run"],
  ["round of gates", "gates"],
] as const;

function describeOneKindEndedForNow(name: string, kind: Work["kind"], { world, work }: Bench): void {
  it(`no longer lists a ${name} that was ended for now, nor does a boros that starts again`, async () => {
    const { underWay, start, again } = await world();
    const ended = work(kind);
    await start(ended);

    await underWay.endForNow(ended);
    expect(await underWay.list()).toEqual([]);
    expect(await (await again()).list()).toEqual([]);
  });

  it(`ends for now what a ${name} started with it`, async () => {
    const { underWay, startThatLeavesProcess } = await world();
    const ended = work(kind);
    const started = await startThatLeavesProcess(ended);
    expect(await started.isRunning()).toBe(true);

    await underWay.endForNow(ended);
    await started.untilGone();
    expect(await underWay.list()).toEqual([]);
  });

  it(`starts a ${name} again under the same name, each time it was ended for now`, async () => {
    const { underWay, start, again } = await world();
    const ended = work(kind);
    await start(ended);
    await underWay.endForNow(ended);
    await start(ended);
    expect(await underWay.list()).toEqual([ended]);

    await (await again()).endForNow(ended);
    expect(await underWay.list()).toEqual([]);
    await start(ended);
    expect(await underWay.list()).toEqual([ended]);
  });

  it(`keeps the answer that a ${name} had left before it was ended for now, and does not run it twice`, async () => {
    const { underWay, carryOutToItsEnd } = await world();
    const over = work(kind);
    const first = await carryOutToItsEnd(over);
    expect(first.timesRun).toBe(1);

    await underWay.endForNow(over);
    expect(await carryOutToItsEnd(over)).toEqual(first);
  });

  it(`may be asked twice to end a ${name} for now, and to end one that never existed, which still starts`, async () => {
    const { underWay, start } = await world();
    const ended = work(kind);
    await start(ended);
    await expect(underWay.endForNow(ended)).resolves.toBeUndefined();
    await expect(underWay.endForNow(ended)).resolves.toBeUndefined();
    expect(await underWay.list()).toEqual([]);

    const never = work(kind);
    await expect(underWay.endForNow(never)).resolves.toBeUndefined();
    await start(never);
    expect(await underWay.list()).toEqual([never]);
  });

  it(`ends for now only the ${name} it is asked to, and not another of the same stream, one of the other kind or one of the same id in another stream`, async () => {
    const { underWay, start } = await world();
    const ended = work(kind);
    const others: Work[] = [
      { kind, ref: { ...ended.ref, id: work(kind).ref.id } },
      { kind: kind === "run" ? "gates" : "run", ref: ended.ref },
      { kind, ref: { ...ended.ref, stream: work(kind).ref.stream } },
    ];
    for (const each of [ended, ...others]) await start(each);

    await underWay.endForNow(ended);
    const listed = await underWay.list();
    expect(listed).toHaveLength(others.length);
    expect(listed).toEqual(expect.arrayContaining(others));
  });

  it(`says of a ${name} that it was ended for now until it starts again, also to a boros that starts again`, async () => {
    const { underWay, start, again } = await world();
    const ended = work(kind);
    expect(await underWay.wasEndedForNow(ended)).toBe(false);
    await start(ended);
    expect(await underWay.wasEndedForNow(ended)).toBe(false);

    await underWay.endForNow(ended);
    await underWay.endForNow(ended);
    expect(await underWay.wasEndedForNow(ended)).toBe(true);
    expect(await (await again()).wasEndedForNow(ended)).toBe(true);
    expect(await underWay.wasEndedForNow(work(kind))).toBe(false);

    await start(ended);
    expect(await underWay.wasEndedForNow(ended)).toBe(false);
  });

  it(`does not say it of a ${name} that had ended by itself, or that never started`, async () => {
    const { underWay, carryOutToItsEnd } = await world();
    const [over, never] = [work(kind), work(kind)];
    await carryOutToItsEnd(over);
    for (const each of [over, never]) {
      await underWay.endForNow(each);
      expect(await underWay.wasEndedForNow(each)).toBe(false);
    }
  });

  it(`never starts again a ${name} that was stopped, whether it was ended for now before or after`, async () => {
    const { underWay, start } = await world();
    const stoppedFirst = work(kind);
    await start(stoppedFirst);
    await underWay.stop(stoppedFirst);
    await underWay.endForNow(stoppedFirst);

    const stoppedLast = work(kind);
    await start(stoppedLast);
    await underWay.endForNow(stoppedLast);
    await underWay.stop(stoppedLast);

    for (const each of [stoppedFirst, stoppedLast]) await expect(start(each)).rejects.toThrow();
    expect(await underWay.list()).toEqual([]);
  });
}

export function describeWorkEndedForNow(bench: Bench): void {
  describe("asked to end work so that it may start again", () => {
    for (const [name, kind] of NAME_OF_EACH_KIND) describeOneKindEndedForNow(name, kind, bench);
  });
}
