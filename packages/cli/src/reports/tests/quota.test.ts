import { type Quotas, quotasOf } from "@boros/application";
import { handClock, RecordedTroubles } from "@boros/application/testing";
import { InstantSchema, PolicySchema } from "@boros/kernel";
import type { QuotaWindow } from "@boros/runtime-claude";
import { describe, expect, it } from "vitest";
import type { Runtimes } from "../../installation/runtimes.ts";
import { keptFor, QUOTA_FRESH_MS, quotaLines, quotasFrom } from "../quota.ts";

/** Runtimes of which only the quota is asked: `limited` answers these windows, and `free` has nothing to read. */
function runtimesWith(windows: readonly QuotaWindow[]): Runtimes {
  const runtime = async () => {
    throw new Error("Reading the quota carries out no run.");
  };
  return {
    limited: { runtime, quota: async () => ({ read: async () => ({ windows }) }) },
    free: { runtime },
  };
}

/** What `boros quota` says under a policy that gives its work to the runtimes named. */
async function said(quotas: Quotas, ...names: string[]): Promise<string[]> {
  const [implement, plan, review] = names.map((runtime) => ({ runtime }));
  const policy = PolicySchema.parse({ routes: { implement, plan, review } });
  return quotaLines(await quotasOf({ policy, quotas, troubles: new RecordedTroubles() }));
}

describe("the quota of a runtime, as `boros quota` says it", () => {
  it("has a line for each window, with how much is used and when it starts again", async () => {
    const resetsAt = InstantSchema.parse(Date.parse("2026-12-21T22:00:00.000Z"));
    const windows = [
      { name: "5 hours", usedPercent: 41.6, resetsAt },
      { name: "7 days", usedPercent: undefined, resetsAt: undefined },
      { name: "30 days", usedPercent: 0, resetsAt: undefined },
    ];

    expect(await said(quotasFrom(runtimesWith(windows)), "limited")).toEqual([
      "limited  5 hours  42% used, resets 2026-12-21T22:00:00.000Z",
      "limited  7 days  use not known",
      "limited  30 days  0% used",
    ]);
  });

  it("says that an account has no limits by plan when its reading has no window", async () => {
    expect(await said(quotasFrom(runtimesWith([])), "limited")).toEqual(["limited  has no limits by plan"]);
  });

  it("says that there is nothing to read for a runtime without a quota, or one that does not exist", async () => {
    expect(await said(quotasFrom(runtimesWith([])), "free", "nobody", "limited")).toEqual([
      "free  has no quota that boros can read",
      "nobody  has no quota that boros can read",
      "limited  has no limits by plan",
    ]);
  });

  it("says that a quota could not be read this time, and still says the others", async () => {
    const broken: Runtimes = {
      ...runtimesWith([]),
      broken: {
        runtime: runtimesWith([])["free"]?.runtime ?? (() => Promise.reject(new Error("No runtime."))),
        quota: async () => ({ read: () => Promise.reject(new Error("Not signed in.")) }),
      },
    };
    expect(await said(quotasFrom(broken), "broken", "limited")).toEqual([
      "broken  has a quota that could not be read this time",
      "limited  has no limits by plan",
    ]);
  });

  it("looks among the runtimes of boros when it is given no others", async () => {
    expect(await said(quotasFrom(), "scripted")).toEqual(["scripted  has no quota that boros can read"]);
  });
});

describe("a quota that is kept for a while", () => {
  /** Quotas that count how many times each runtime was read, and fail while they are told to. */
  function counted() {
    const reads: string[] = [];
    const state = { failing: false };
    const quotas: Quotas = {
      read: async (runtime) => {
        reads.push(runtime);
        if (state.failing) throw new Error("Not signed in.");
        return [{ name: `reading ${reads.length}` }];
      },
    };
    return { reads, state, quotas };
  }

  it("is read once for everyone who asks before it is stale, and again from then on", async () => {
    const { reads, quotas } = counted();
    const clock = handClock();
    const kept = keptFor(quotas, clock);

    const [first, second] = await Promise.all([kept.read("limited"), kept.read("limited")]);
    expect(first).toEqual([{ name: "reading 1" }]);
    expect(second).toBe(first);
    clock.advance(QUOTA_FRESH_MS - 1);
    expect(await kept.read("limited")).toBe(first);
    expect(reads).toEqual(["limited"]);

    clock.advance(1);
    expect(await kept.read("limited")).toEqual([{ name: "reading 2" }]);
    // The new reading is kept from when it was made, not from the first.
    clock.advance(QUOTA_FRESH_MS - 1);
    expect(await kept.read("limited")).toEqual([{ name: "reading 2" }]);
    expect(reads).toEqual(["limited", "limited"]);
  });

  it("is kept for each runtime apart, for as long as it is told", async () => {
    const { reads, quotas } = counted();
    const clock = handClock();
    const kept = keptFor(quotas, clock, 10);

    await kept.read("limited");
    expect(await kept.read("other")).toEqual([{ name: "reading 2" }]);
    clock.advance(10);
    expect(await kept.read("limited")).toEqual([{ name: "reading 3" }]);
    expect(reads).toEqual(["limited", "other", "limited"]);
  });

  it("is not kept when the reading failed: the next one who asks has it read again", async () => {
    const { reads, state, quotas } = counted();
    const kept = keptFor(quotas, handClock());

    state.failing = true;
    await expect(kept.read("limited")).rejects.toThrow("Not signed in.");
    state.failing = false;
    expect(await kept.read("limited")).toEqual([{ name: "reading 2" }]);
    expect(reads).toEqual(["limited", "limited"]);
  });
});
