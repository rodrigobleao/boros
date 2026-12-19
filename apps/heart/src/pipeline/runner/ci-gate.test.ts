import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp";
import type { CiVerdict } from "../../ci/classify";
import { Db } from "../../db/database";
import { infraRerunOf, infraRerunWaitMs, RunnerCiGate } from "./ci-gate";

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

describe("CI red on GitHub infrastructure in the merge phase (boros#1450)", () => {
  const SHA = "693db7a1dcefd6996ddb3aa5276ed99a9add1ced";
  const network: CiVerdict = {
    kind: "infrastructure",
    cause: "network",
    detail: "The requested URL returned error: 503",
    action: "",
    signature: "infra:network",
    startedAt: null,
    sha: SHA,
  };

  /** watchCi of a running card on a fake backend: `states` are the check states it reads, in order. */
  function infraGate(states: string[], infraReruns = 3) {
    const db = new Db(`${tempDir("ci-infra")}/state.db`);
    const reruns: string[] = [];
    const queue = [...states];
    const self = {
      active: new Map([["app/SWEEP-2", {}]]),
      ciWaits: new Set<string>(),
      d: {
        db,
        checksPollMs: 1,
        settings: { get: () => ({ ci: { infraReruns } }) },
        backend: {
          checks: async () => queue.shift() ?? "failure",
          rerunChecks: async (_p: Project, _c: Card, branch: string) => {
            reruns.push(branch);
          },
        },
      },
      ciVerdict: async () => network,
    };
    const watch = () => RunnerCiGate.prototype.watchCi.call(self as never, project, card, "fix/x");
    return { db, watch, reruns, self };
  }

  it("reruns CI within ci.infraReruns and marks the reruns exhausted while CI stays red on the same commit", async () => {
    const g = infraGate([]);
    const state = await g.watch();
    expect(state).toBe("cancelled");
    expect(g.reruns).toHaveLength(3);
    expect(g.self.ciWaits.size).toBe(0);
    const record = infraRerunOf(g.db, "app", "SWEEP-2");
    expect(record).toMatchObject({ sha: SHA, cause: "network", reruns: 3, max: 3, exhausted: true });
  });

  it("merges on once a rerun passes, forgetting the reruns", async () => {
    const g = infraGate(["failure", "pending", "success"]);
    expect(await g.watch()).toBe("success");
    expect(g.reruns).toHaveLength(1);
    expect(infraRerunOf(g.db, "app", "SWEEP-2")).toBeNull();
  });

  it("never reruns when ci.infraReruns is 0", async () => {
    const g = infraGate([], 0);
    expect(await g.watch()).toBe("cancelled");
    expect(g.reruns).toHaveLength(0);
    expect(infraRerunOf(g.db, "app", "SWEEP-2")?.exhausted).toBe(true);
  });

  it("waits longer before each rerun", () => {
    expect(infraRerunWaitMs(1, 20_000)).toBe(60_000);
    expect(infraRerunWaitMs(2, 20_000)).toBe(120_000);
    expect(infraRerunWaitMs(3, 20_000)).toBe(240_000);
    expect(infraRerunWaitMs(10, 20_000)).toBe(15 * 60_000);
  });
});
