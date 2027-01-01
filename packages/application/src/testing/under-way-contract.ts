import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import type { UnderWay, Work } from "../ports.ts";
import { describeWorkEndedForNow } from "./ended-for-now-contract.ts";
import { describeWhatEndedWorkLeft, type WorkThatLeavesProcesses } from "./left-by-work-contract.ts";
import { describeRunsUnderWayOfStream } from "./runs-of-stream-contract.ts";

export type WorkCarriedOut = { readonly answer: unknown; readonly timesRun: number };

export type UnderWayUnderTest = WorkThatLeavesProcesses & {
  readonly underWay: UnderWay;
  /**
   * Starts a piece of work that goes on until it is ended. Resolves once the work is under way, and
   * fails when it was refused. The application has nothing of the platform, so each side starts its
   * work its own way.
   */
  start(work: Work): Promise<void>;
  /** What a boros that starts again over the same world sees under way. */
  again(): UnderWay | Promise<UnderWay>;
  carryOutToItsEnd(work: Work): Promise<WorkCarriedOut>;
};

export type BenchOfUnderWay = {
  readonly world: () => Promise<UnderWayUnderTest>;
  readonly work: (kind: Work["kind"]) => Work;
};

const KINDS = ["run", "gates"] as const;

const KIND_NAMES: Record<Work["kind"], string> = { run: "run", gates: "round of gates" };

const otherThan = (kind: Work["kind"]): Work["kind"] => (kind === "run" ? "gates" : "run");

/** The same pieces of work in any order: the port promises no order. */
function expectListed(listed: readonly Work[], expected: readonly Work[]): void {
  expect(listed).toHaveLength(expected.length);
  expect(listed).toEqual(expect.arrayContaining([...expected]));
}

/**
 * What every way of following the work under way outside boros owes the application, whatever
 * stands behind it. An adapter calls this from its own tests, with real work on a throwaway folder.
 */
export function describeUnderWay(
  name: string,
  make: () => UnderWayUnderTest | Promise<UnderWayUnderTest>,
): void {
  describe(`${name}, as what is under way`, () => {
    let names = 0;
    const fresh = () => `under-way-${++names}`;
    /** A piece of work that no other case knows of: its stream and its id are its own. */
    const work = (kind: Work["kind"]): Work => ({
      kind,
      ref: { stream: StreamIdSchema.parse(fresh()), id: EffectIdSchema.parse(fresh()) },
    });

    const made: UnderWayUnderTest[] = [];
    const world = async () => {
      const each = await make();
      made.push(each);
      return each;
    };
    // What a case leaves under way is ended, so that nothing it started outlives the tests.
    afterEach(async () => {
      for (const each of made.splice(0)) {
        for (const left of await each.underWay.list()) await each.underWay.stop(left);
      }
    });

    it("lists nothing in a world where nothing was started", async () => {
      const { underWay } = await world();
      expect(await underWay.list()).toEqual([]);
    });

    it("lists what was started and has not ended, with its kind and its ref, also to a boros that starts again", async () => {
      const { underWay, start, again } = await world();
      const run = work("run");
      const round = work("gates");
      await start(run);
      await start(round);

      expectListed(await underWay.list(), [run, round]);
      expectListed(await (await again()).list(), [run, round]);
    });

    for (const kind of KINDS) {
      it(`ends only the ${KIND_NAMES[kind]} it is asked to end, and not another one, one of the other kind or one of the same id in another stream`, async () => {
        const { underWay, start } = await world();
        const ended = work(kind);
        const another = { kind, ref: { ...ended.ref, id: work(kind).ref.id } };
        const ofTheOtherKind = { kind: otherThan(kind), ref: ended.ref };
        const elsewhere = { kind, ref: { ...ended.ref, stream: work(kind).ref.stream } };
        for (const each of [ended, another, ofTheOtherKind, elsewhere]) await start(each);

        await underWay.stop(ended);
        expectListed(await underWay.list(), [another, ofTheOtherKind, elsewhere]);
      });

      it(`no longer lists a ${KIND_NAMES[kind]} once it was ended, nor does a boros that starts again`, async () => {
        const { underWay, start, again } = await world();
        const ended = work(kind);
        await start(ended);

        await underWay.stop(ended);
        expect(await underWay.list()).not.toContainEqual(ended);
        expect(await (await again()).list()).not.toContainEqual(ended);
      });

      it(`may be asked twice to end a ${KIND_NAMES[kind]}, and to end one that never existed`, async () => {
        const { underWay, start } = await world();
        const ended = work(kind);
        await start(ended);

        await expect(underWay.stop(ended)).resolves.toBeUndefined();
        await expect(underWay.stop(ended)).resolves.toBeUndefined();
        await expect(underWay.stop(work(kind))).resolves.toBeUndefined();
        expect(await underWay.list()).toEqual([]);
      });

      it(`never starts a ${KIND_NAMES[kind]} that was ended before it started, and still starts others of the same ref or id`, async () => {
        const { underWay, start } = await world();
        const ended = work(kind);
        await underWay.stop(ended);

        // Refused, or at least never under way: either keeps the promise.
        await start(ended).catch(() => undefined);
        expect(await underWay.list()).not.toContainEqual(ended);

        const ofTheOtherKind = { kind: otherThan(kind), ref: ended.ref };
        const elsewhere = { kind, ref: { ...ended.ref, stream: work(kind).ref.stream } };
        await start(ofTheOtherKind);
        await start(elsewhere);
        expectListed(await underWay.list(), [ofTheOtherKind, elsewhere]);
      });
    }

    describeRunsUnderWayOfStream({ world, work });
    describeWorkEndedForNow({ world, work });
    describeWhatEndedWorkLeft({ world, work });
  });
}
