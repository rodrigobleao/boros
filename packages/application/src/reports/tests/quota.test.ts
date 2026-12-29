import { InstantSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../../testing/projects.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { type Quotas, QuotaWindowSchema, quotasOf, RuntimeQuotaSchema } from "../quota.ts";

const resetsAt = InstantSchema.parse(1_800_000_000_000);
const WINDOWS = [{ name: "5 hours", usedPercent: 41.6, resetsAt }, { name: "7 days" }];

/** A policy that gives each kind of work to another runtime. */
const SEVERAL = PolicySchema.parse({
  ...TEST_POLICY,
  routes: {
    implement: { runtime: "limited" },
    plan: { runtime: "broken" },
    review: { runtime: "free" },
    rescue: { runtime: "plain" },
    propose: { runtime: "other" },
  },
});

/** Quotas where `limited` has windows, `free` has no limits by plan, `broken` fails, and no other is read. */
function quotas(asked: string[] = []): Quotas {
  return {
    read: async (runtime) => {
      asked.push(runtime);
      if (runtime === "broken") throw new Error("Claude Code is not signed in.");
      if (runtime === "limited") return WINDOWS;
      return runtime === "free" ? [] : undefined;
    },
  };
}

describe("the quota of the runtimes", () => {
  it("is read for every runtime that the policy gives work to, whoever implements first", async () => {
    const asked: string[] = [];
    const troubles = new RecordedTroubles();

    const found = await quotasOf({ policy: SEVERAL, quotas: quotas(asked), troubles });
    expect(found).toEqual([
      { runtime: "limited", kind: "read", windows: WINDOWS },
      { runtime: "broken", kind: "failed" },
      { runtime: "free", kind: "read", windows: [] },
      { runtime: "plain", kind: "unreadable" },
      { runtime: "other", kind: "unreadable" },
    ]);
    expect(asked).toEqual(["limited", "broken", "free", "plain", "other"]);
  });

  it("is read once for a runtime that the policy gives several kinds of work to", async () => {
    const asked: string[] = [];
    const routes = {
      implement: { runtime: "limited" },
      review: { runtime: "limited", model: "reader" },
      rescue: { runtime: "free" },
      propose: { runtime: "limited" },
    };
    const policy = PolicySchema.parse({ ...TEST_POLICY, routes });

    const found = await quotasOf({ policy, quotas: quotas(asked), troubles: new RecordedTroubles() });
    expect(found.map((quota) => quota.runtime)).toEqual(["limited", "free"]);
    expect(asked).toEqual(["limited", "free"]);
  });

  it("is read for the runtime that a route names to use while it is held, after the runtime of that route", async () => {
    const asked: string[] = [];
    const routes = {
      implement: { runtime: "limited", whileHeld: { runtime: "free" } },
      review: { runtime: "plain", whileHeld: { runtime: "limited", model: "reader" } },
      propose: { runtime: "plain", whileHeld: { runtime: "other" } },
    };
    const policy = PolicySchema.parse({ ...TEST_POLICY, routes });

    const found = await quotasOf({ policy, quotas: quotas(asked), troubles: new RecordedTroubles() });
    expect(found.map((quota) => quota.runtime)).toEqual(["limited", "free", "plain", "other"]);
    expect(asked).toEqual(["limited", "free", "plain", "other"]);
  });

  it("is read for the runtime that answers an interview, and for the one that stands in for it", async () => {
    const asked: string[] = [];
    const interview = { runtime: "plain", whileHeld: { runtime: "other" } };
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      routes: { implement: { runtime: "limited" }, interview, propose: { runtime: "free" } },
    });

    await quotasOf({ policy, quotas: quotas(asked), troubles: new RecordedTroubles() });
    expect(asked).toEqual(["limited", "plain", "other", "free"]);
  });

  it("is read for the one runtime of a policy that names only who implements", async () => {
    const found = await quotasOf({ policy: TEST_POLICY, quotas: quotas(), troubles: new RecordedTroubles() });
    expect(found).toEqual([{ runtime: "fake", kind: "unreadable" }]);
  });

  it("says a reading that failed as a trouble of that quota, and that it is over when it is read again", async () => {
    const troubles = new RecordedTroubles();
    await quotasOf({ policy: SEVERAL, quotas: quotas(), troubles });

    expect(troubles.told).toEqual([
      { about: "the quota of limited", wrong: [] },
      {
        about: "the quota of broken",
        wrong: ["The quota of broken could not be read. Claude Code is not signed in."],
      },
      { about: "the quota of free", wrong: [] },
      { about: "the quota of plain", wrong: [] },
      { about: "the quota of other", wrong: [] },
    ]);
  });

  it("is what its schemas describe: a window may say neither how much is used nor when it starts again", () => {
    expect(QuotaWindowSchema.parse({ name: "7 days" })).toEqual({ name: "7 days" });
    expect(QuotaWindowSchema.safeParse({ usedPercent: 3 }).success).toBe(false);
    expect(QuotaWindowSchema.safeParse({ name: "7 days", usedPercent: "3" }).success).toBe(false);
    expect(QuotaWindowSchema.safeParse({ name: "7 days", resetsAt: -1 }).success).toBe(false);
    for (const quota of [
      { runtime: "limited", kind: "read", windows: WINDOWS },
      { runtime: "broken", kind: "failed" },
      { runtime: "plain", kind: "unreadable" },
    ]) {
      expect(RuntimeQuotaSchema.parse(quota)).toEqual(quota);
    }
    expect(RuntimeQuotaSchema.safeParse({ runtime: "limited", kind: "read" }).success).toBe(false);
    expect(RuntimeQuotaSchema.safeParse({ runtime: "Not A Name", kind: "failed" }).success).toBe(false);
    expect(RuntimeQuotaSchema.safeParse({ kind: "unreadable" }).success).toBe(false);
  });
});
