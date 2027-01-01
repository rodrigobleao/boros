import { describe, expect, it } from "vitest";
import type { RunRequest } from "../agent/run-contract.ts";
import type { AgentRuntime } from "../ports.ts";

export type WayToLoseStart = "killed" | "ended_by_boros";

export type RuntimeThatLosesStarts = {
  readonly runtime: AgentRuntime;
  readonly request: (id: string) => RunRequest;
  readonly loseStart: (request: RunRequest, way: WayToLoseStart) => Promise<void>;
};

const KILLED = { kind: "signal", signal: "SIGKILL" };
const ENDED_BY_BOROS = { kind: "ended_by_boros" };

export function describeLostStartsOfRuns(
  name: string,
  make: () => RuntimeThatLosesStarts | Promise<RuntimeThatLosesStarts>,
): void {
  describe(`${name}, asked which starts of a run were lost`, () => {
    it("lists none for a run that never started, nor for one that left its report", async () => {
      const { runtime, request } = await make();
      const asked = request("lost-none");
      expect(await runtime.listLostStarts(asked.run)).toEqual([]);

      await runtime.start(asked);
      expect(await runtime.listLostStarts(asked.run)).toEqual([]);
    });

    it("lists each with how it ended, the oldest first, and the same when it is asked twice", async () => {
      const { runtime, request, loseStart } = await make();
      const asked = request("lost-thrice");
      await loseStart(asked, "killed");
      await loseStart(asked, "ended_by_boros");
      await loseStart(asked, "killed");

      const listed = await runtime.listLostStarts(asked.run);
      expect(listed.map(({ ending }) => ending)).toEqual([KILLED, ENDED_BY_BOROS, KILLED]);
      expect(await runtime.listLostStarts(asked.run)).toEqual(listed);
      expect(await runtime.resume(asked.run)).toBeUndefined();
    });

    it("lists them still once the run was started again and left its report, and none for another run", async () => {
      const { runtime, request, loseStart } = await make();
      const asked = request("lost-once");
      await loseStart(asked, "killed");
      await runtime.start(asked);

      expect((await runtime.listLostStarts(asked.run)).map(({ ending }) => ending)).toEqual([KILLED]);
      expect(await runtime.listLostStarts(request("lost-never").run)).toEqual([]);
    });
  });
}
