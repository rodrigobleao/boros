import { describe, expect, it } from "vitest";
import type { RunRequest } from "../agent/run-contract.ts";
import type { AgentRuntime } from "../ports.ts";

export type RuntimeThatKeepsSessions = {
  readonly runtime: AgentRuntime;
  readonly request: (id: string) => RunRequest;
  readonly loseStartThatSaid: (request: RunRequest, sessions: readonly string[]) => Promise<void>;
};

export function describeKeptSessionsOfRuns(
  name: string,
  make: () => RuntimeThatKeepsSessions | Promise<RuntimeThatKeepsSessions>,
): void {
  describe(`${name}, asked which session it keeps of a run`, () => {
    it("names the last one that a lost start said, the same when it is asked twice, and none for another run", async () => {
      const { runtime, request, loseStartThatSaid } = await make();
      const asked = request("kept-last");
      expect(await runtime.findKeptSession(asked.run)).toBeUndefined();

      await loseStartThatSaid(asked, ["session-a", "session-b"]);
      expect(await runtime.findKeptSession(asked.run)).toBe("session-b");
      expect(await runtime.findKeptSession(asked.run)).toBe("session-b");
      expect(await runtime.findKeptSession(request("kept-never").run)).toBeUndefined();
    });

    it("names the one of the start before when a start that picked it up was lost before it said any", async () => {
      const { runtime, request, loseStartThatSaid } = await make();
      const asked = request("kept-before");
      await loseStartThatSaid(asked, ["session-a"]);
      await loseStartThatSaid({ ...asked, session: "session-a" }, []);
      expect(await runtime.findKeptSession(asked.run)).toBe("session-a");

      await loseStartThatSaid({ ...asked, session: "session-a" }, ["session-c"]);
      expect(await runtime.findKeptSession(asked.run)).toBe("session-c");
    });

    it("forgets the session it keeps when it is started with none, also when that start dies before it says one", async () => {
      const { runtime, request, loseStartThatSaid } = await make();
      const asked = request("kept-forgotten");
      await loseStartThatSaid(asked, ["session-a"]);
      await loseStartThatSaid(asked, []);
      expect(await runtime.findKeptSession(asked.run)).toBeUndefined();

      await loseStartThatSaid(asked, ["session-b"]);
      expect(await runtime.findKeptSession(asked.run)).toBe("session-b");
    });
  });
}
