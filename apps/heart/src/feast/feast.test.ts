import { describe, expect, it } from "vitest";
import { maskSecrets } from "../transcripts/mask";
import { nextProject } from "./allocate";
import { type AlwaysFeastingInput, planAlwaysFeasting } from "./always";

describe("nextProject (weighted fair share by cost)", () => {
  it("gives the slot to the project furthest below its share", () => {
    const next = nextProject([
      { project: "rn", share: 60, cost: 70, eating: true, hasStartable: true },
      { project: "web", share: 40, cost: 30, eating: true, hasStartable: true },
    ]);
    expect(next).toBe("web");
  });

  it("lends the share of a project with nothing to start", () => {
    expect(
      nextProject([
        { project: "rn", share: 60, cost: 10, eating: true, hasStartable: false },
        { project: "web", share: 40, cost: 90, eating: true, hasStartable: true },
      ]),
    ).toBe("web");
  });

  it("ignores projects that are not eating", () => {
    expect(
      nextProject([{ project: "rn", share: 100, cost: 0, eating: false, hasStartable: true }]),
    ).toBeNull();
  });
});

const base: AlwaysFeastingInput = {
  now: new Date("2026-12-03T15:00:00Z"),
  enabled: true,
  todayWeAreFeasting: false,
  lastUserActivity: new Date("2026-12-03T13:00:00Z"),
  windowUsedPct: 50,
  windowResetsAt: new Date("2026-12-03T19:00:00Z"),
  weeklyUsedPct: 40,
  burnSamples: Array(10).fill(8),
  expectedAgents: 2,
  safetyMarginMinutes: 60,
  idleMinutes: 60,
  minSamples: 10,
  coldStartHours: 3,
  weeklyReserve: 0.2,
  stopAtUsage: 0.9,
};

describe("planAlwaysFeasting", () => {
  it("computes the start from remaining quota and measured burn rate", () => {
    // remaining 40% / (8%/h × 2 agents) = 2.5h; deadline 18:00 → start 15:30
    const p = planAlwaysFeasting(base);
    expect(p.startAt?.toISOString()).toBe("2026-12-03T15:30:00.000Z");
    expect(p.shouldRun).toBe(false);
  });

  it("starts now and reports the expected leftover when there is not enough time", () => {
    const p = planAlwaysFeasting({ ...base, windowUsedPct: 0, expectedAgents: 1 });
    expect(p.shouldRun).toBe(true);
    expect(p.expectedLeftoverPct).toBe(66); // 90 − 8%/h × 3h
  });

  it("waits while the user is active unless today we are feasting", () => {
    const active = {
      ...base,
      now: new Date("2026-12-03T16:00:00Z"),
      lastUserActivity: new Date("2026-12-03T15:45:00Z"),
    };
    expect(planAlwaysFeasting(active).reason).toBe("you are active");
    expect(planAlwaysFeasting({ ...active, todayWeAreFeasting: true }).shouldRun).toBe(true);
  });

  it("respects the weekly reserve, even when feasting today", () => {
    const p = planAlwaysFeasting({ ...base, weeklyUsedPct: 81, todayWeAreFeasting: true });
    expect(p.shouldRun).toBe(false);
    expect(p.reason).toMatch(/weekly reserve/);
  });

  it("uses the conservative cold start until enough samples exist", () => {
    const p = planAlwaysFeasting({ ...base, burnSamples: [8, 8] });
    expect(p.startAt?.toISOString()).toBe("2026-12-03T15:00:00.000Z"); // 19:00 − 1h − 3h
  });

  it("keeps a start time computed earlier until it is recomputed", () => {
    const fixed = new Date(base.now.getTime() + 3_600_000);
    const p = planAlwaysFeasting({ ...base, fixedStartAt: fixed });
    expect(p.startAt).toEqual(fixed);
    expect(p.shouldRun).toBe(false);
  });

  it("never plans without usage data", () => {
    expect(planAlwaysFeasting({ ...base, windowUsedPct: null }).shouldRun).toBe(false);
  });
});

describe("maskSecrets", () => {
  it("masks common secret formats", () => {
    const text = `ANTHROPIC=sk-ant-api03-abcdefghijklmnopqrstuv token ghp_${"a".repeat(36)} password=hunter2hunter`;
    const out = maskSecrets(text);
    expect(out).not.toContain("sk-ant-api03");
    expect(out).not.toContain("ghp_");
    expect(out).toContain("password=[REDACTED]");
  });
});
