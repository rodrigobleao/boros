import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { RunnerCiGate } from "./ci-gate";

const project = { slug: "app", repos: [{ name: "app", path: "/x", github: "a/app" }] } as unknown as Project;
const card = { id: "SWEEP-2", repo: "app" } as unknown as Card;

describe("watchCi's checks deadline (sweep #24)", () => {
  it("ends a CI wait as a failure once the injected clock passes the deadline", async () => {
    let now = Date.parse("2026-12-12T10:00:00Z");
    let polls = 0;
    const self = {
      active: new Map(),
      ciWaits: new Set<string>(),
      d: {
        now: () => new Date(now),
        checksTimeoutMs: 60 * 60_000,
        checksPollMs: 1,
        backend: {
          checks: async () => {
            polls++;
            // The second poll happens two hours later on the injected clock, past the hour-long deadline.
            if (polls === 2) now += 2 * 60 * 60_000;
            if (polls > 5) throw new Error("the deadline did not follow the injected clock");
            return "pending";
          },
          rerunChecks: async () => {},
        },
      },
      ciVerdict: async () => null,
    };
    const state = await RunnerCiGate.prototype.watchCi.call(self as never, project, card, "chore/x");
    expect(state).toBe("failure");
    expect(polls).toBe(2);
  });
});
