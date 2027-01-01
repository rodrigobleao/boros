import { describe, expect, it } from "vitest";
import type { Work } from "../ports.ts";
import type { BenchOfUnderWay } from "./under-way-contract.ts";

export function describeRunsUnderWayOfStream({ world, work }: BenchOfUnderWay): void {
  describe("asked for the runs under way of one stream", () => {
    it("gives each of them, also to a boros that starts again, and no run of another stream, not even one of the same id, and no round of gates", async () => {
      const { underWay, start, again } = await world();
      const { ref } = work("run");
      const another = { ...ref, id: work("run").ref.id };
      const elsewhere = { ...ref, stream: work("run").ref.stream };
      const started: Work[] = [
        { kind: "run", ref },
        { kind: "run", ref: another },
        { kind: "run", ref: elsewhere },
        { kind: "gates", ref },
        { kind: "gates", ref: { ...ref, id: work("gates").ref.id } },
      ];
      for (const each of started) await start(each);

      for (const asked of [underWay, await again()]) {
        const ofStream = await asked.listRunsUnderWayOfStream(ref.stream);
        expect(ofStream).toHaveLength(2);
        expect(ofStream).toEqual(expect.arrayContaining([ref, another]));
        expect(await asked.listRunsUnderWayOfStream(elsewhere.stream)).toEqual([elsewhere]);
      }
    });

    it("gives nothing for a stream with no folder, with and without work of another one under way", async () => {
      const { underWay, start } = await world();
      const { stream } = work("run").ref;
      expect(await underWay.listRunsUnderWayOfStream(stream)).toEqual([]);

      await start(work("run"));
      expect(await underWay.listRunsUnderWayOfStream(stream)).toEqual([]);
    });

    it("gives no run that ended, by itself, for now or for good, nor does a boros that starts again", async () => {
      const { underWay, start, again, carryOutToItsEnd } = await world();
      const lasting = work("run");
      const ofSameStream = (): Work => ({ kind: "run", ref: { ...lasting.ref, id: work("run").ref.id } });
      const [stopped, endedForNow] = [ofSameStream(), ofSameStream()];
      for (const each of [lasting, stopped, endedForNow]) await start(each);

      await underWay.stop(stopped);
      await underWay.endForNow(endedForNow);
      await carryOutToItsEnd(ofSameStream());

      for (const asked of [underWay, await again()])
        expect(await asked.listRunsUnderWayOfStream(lasting.ref.stream)).toEqual([lasting.ref]);
    });
  });
}
