import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Leftovers, UnderWay } from "../ports.ts";

export type LeftoversUnderTest = {
  readonly leftovers: Leftovers;
  /** What looks for the work under way over the same world. */
  readonly underWay: UnderWay;
  /**
   * Leaves what a run and a round of gates of the stream leave behind them, as a stream that ended.
   * Each time it is a new run and a new round, as the stream that is taken up again makes.
   */
  leave(stream: StreamId): Promise<void>;
  /** Whether anything that the stream left is still there, wherever it is. */
  holds(stream: StreamId): Promise<boolean>;
  /**
   * Leaves what a removal of the stream after `afterDays` leaves when its process died halfway: the
   * record that it was removed written, and what the stream left moved aside and not yet deleted.
   */
  cutShort(stream: StreamId, afterDays: number): Promise<void>;
  /** The same leftovers as a boros that starts again over the same world sees them. */
  again(): Leftovers | Promise<Leftovers>;
};

const KEPT = { status: "kept" } as const;
const removedAfter = (afterDays: number) => ({ status: "removed", afterDays }) as const;
const removingAfter = (afterDays: number) => ({ status: "removing", afterDays }) as const;

/**
 * What every way of keeping what the runs and the gates of a stream leave owes the application,
 * whatever stands behind it. An adapter calls this from its own tests, on a throwaway world.
 */
export function describeLeftovers(
  name: string,
  make: () => LeftoversUnderTest | Promise<LeftoversUnderTest>,
): void {
  describe(`${name}, as what the streams leave`, () => {
    let names = 0;
    /** A stream that no other case knows of. */
    const fresh = () => StreamIdSchema.parse(`leftovers-${++names}`);

    it("keeps what a stream left until it is removed", async () => {
      const { leftovers, leave, holds } = await make();
      const stream = fresh();
      await leave(stream);

      expect(await holds(stream)).toBe(true);
      expect(await leftovers.statusOf(stream)).toEqual(KEPT);
    });

    it("removes all that a stream left, and nothing that another left, and says after how many days, also to a boros that starts again", async () => {
      const { leftovers, leave, holds, again } = await make();
      const removed = fresh();
      const other = fresh();
      await leave(removed);
      await leave(other);

      await leftovers.remove(removed, 30);
      expect(await holds(removed)).toBe(false);
      expect(await holds(other)).toBe(true);
      expect(await leftovers.statusOf(removed)).toEqual(removedAfter(30));
      expect(await leftovers.statusOf(other)).toEqual(KEPT);
      const later = await again();
      expect(await later.statusOf(removed)).toEqual(removedAfter(30));
      expect(await later.statusOf(other)).toEqual(KEPT);
    });

    it("gives the same result when it is asked twice, and keeps the days of the first time", async () => {
      const { leftovers, leave, holds } = await make();
      const stream = fresh();
      await leave(stream);

      await leftovers.remove(stream, 7);
      await leftovers.remove(stream, 7);
      await leftovers.remove(stream, 90);
      expect(await holds(stream)).toBe(false);
      expect(await leftovers.statusOf(stream)).toEqual(removedAfter(7));
    });

    it("keeps what a stream left after it was removed, as one taken up again leaves it, until a removal takes it with days of its own", async () => {
      const { leftovers, leave, holds, again } = await make();
      const stream = fresh();
      await leave(stream);
      await leftovers.remove(stream, 30);
      await leave(stream);

      expect(await holds(stream)).toBe(true);
      expect(await leftovers.statusOf(stream)).toEqual(KEPT);
      expect(await (await again()).statusOf(stream)).toEqual(KEPT);
      await leftovers.remove(stream, 60);
      expect(await holds(stream)).toBe(false);
      expect(await leftovers.statusOf(stream)).toEqual(removedAfter(60));
    });

    it("says nothing was removed of a stream that left nothing and whose removal was never asked", async () => {
      const { leftovers, holds, again } = await make();
      const stream = fresh();

      expect(await holds(stream)).toBe(false);
      expect(await leftovers.statusOf(stream)).toEqual(KEPT);
      expect(await (await again()).statusOf(stream)).toEqual(KEPT);
    });

    it("may be asked of a stream that left nothing, and says then that it was removed", async () => {
      const { leftovers, holds } = await make();
      const stream = fresh();

      await leftovers.remove(stream, 0);
      expect(await holds(stream)).toBe(false);
      expect(await leftovers.statusOf(stream)).toEqual(removedAfter(0));
    });

    it("finishes a removal that was cut short, which shows nothing under way meanwhile and says it is still to be finished, with the days of its record", async () => {
      const { leftovers, underWay, leave, holds, cutShort, again } = await make();
      const stream = fresh();
      const other = fresh();
      await leave(stream);
      await leave(other);
      await cutShort(stream, 30);

      const ofTheStream = (await underWay.list()).filter((work) => work.ref.stream === stream);
      expect(ofTheStream).toEqual([]);
      expect(await holds(stream)).toBe(true);
      expect(await leftovers.statusOf(stream)).toEqual(removingAfter(30));
      expect(await (await again()).statusOf(stream)).toEqual(removingAfter(30));
      expect(await leftovers.statusOf(other)).toEqual(KEPT);

      await (await again()).remove(stream, 60);
      expect(await holds(stream)).toBe(false);
      expect(await holds(other)).toBe(true);
      expect(await leftovers.statusOf(stream)).toEqual(removedAfter(30));
    });
  });
}
