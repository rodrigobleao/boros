import { describe, expect, it } from "vitest";
import { type MakeGates, roundNamed } from "./gates-under-test.ts";

export function describeGatesOfLostRun(name: string, make: MakeGates): void {
  describe(`${name}, asked again for a run that lost a start`, () => {
    it("runs every gate anew for each start that was lost, and none again when it is asked the same", async () => {
      const under = await make();
      const passing = [under.passing("fetch"), under.passing("install")];
      const askAfterLosses = (lostStartsOfItsRun?: number) =>
        under.gates.runRound(
          roundNamed(
            "run-1-setup",
            under,
            passing.map((gate) =>
              lostStartsOfItsRun === undefined ? gate : { ...gate, lostStartsOfItsRun },
            ),
          ),
        );
      const timesRun = async () => [await under.ran("fetch"), await under.ran("install")];

      for (const [losses, times] of [
        [undefined, 1],
        [1, 2],
        [1, 2],
        [2, 3],
        [2, 3],
      ] as const) {
        expect(await askAfterLosses(losses)).toMatchObject({ kind: "passed" });
        expect(await timesRun()).toEqual([times, times]);
      }
    });
  });
}
