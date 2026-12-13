import { type DetectorInput, SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { PromptSizes } from "../sessions/prompt-size";
import { promptGrowthDetector } from "./prompt-growth";
import { DetectorRegistry } from "./registry";

const HOUR = 3_600_000;
const limits = SettingsSchema.shape.detectors.parse(undefined).promptGrowth;

/** A prompt-size store on an injected clock, and the detector over it as the heart wires it. */
function setup(db = new Db(":memory:"), start = Date.parse("2026-12-01T00:00:00Z")) {
  const clock = { now: start };
  const sizes = new PromptSizes(db, () => new Date(clock.now));
  const problems: Array<{ title: string; body: string }> = [];
  let n = 0;
  const registry = new DetectorRegistry<DetectorInput>(() => {}).register(
    promptGrowthDetector({
      limits: () => limits,
      growth: (l) => sizes.growth(l),
      raised: () => sizes.raised(),
      setRaised: (roles) => sizes.setRaised(roles),
      problem: (title, body) => problems.push({ title, body }),
    }),
  );
  return {
    db,
    clock,
    problems,
    /** One session of `role` starting now with a fixed prefix of `tokens`. */
    session: (role: string, tokens: number) => {
      n += 1;
      sizes.record({ id: `${role}-${clock.now}-${n}`, project: "app", kind: "fang", role }, [
        { kind: "boros", part: "Constitution", tokens },
      ]);
    },
    tick: (hours = 0) => {
      clock.now += hours * HOUR;
      return registry.run({ now: new Date(clock.now), events: [] });
    },
  };
}

/** A week of fang sessions of 10 000 tokens, one every 12 hours. */
function baseline(t: ReturnType<typeof setup>): void {
  for (let i = 0; i < 14; i++) {
    t.session("fang", 10_000);
    t.tick(12);
  }
}

describe("prompt-growth detector (HEART-179)", () => {
  it("raises one heart.problem when a role's fixed prefix grows more than 20% over its 7-day average", () => {
    const t = setup();
    baseline(t);
    t.session("fang", 11_000);
    expect(t.tick(1).raised).toEqual([]);
    expect(t.problems).toEqual([]);
    t.session("fang", 15_000);
    t.session("fang", 15_000);
    // Growth is read at most every ten minutes.
    const pass = t.tick(1);
    expect(pass.raised.map((s) => `${s.detector}:${s.key}`)).toEqual(["prompt-growth:fang"]);
    expect(t.problems).toHaveLength(1);
    expect(t.problems[0]?.title).toBe("The fixed prompt of fang sessions grew 28%");
    expect(t.problems[0]?.body).toContain("~12750 tokens");
    for (let i = 0; i < 5; i++) t.tick(1);
    expect(t.problems).toHaveLength(1);
  });

  it("does not raise it again after a restart while the growth holds, and again once it came back", () => {
    const t = setup();
    baseline(t);
    t.session("fang", 15_000);
    t.tick(1);
    expect(t.problems).toHaveLength(1);
    // A restarted heart: a new detector over the same database.
    const again = setup(t.db, t.clock.now);
    again.tick(1);
    expect(again.problems).toEqual([]);
    // A day later the grown sessions left the recent window: the growth is over.
    expect(again.tick(25).cleared.map((s) => s.key)).toEqual(["fang"]);
    // Then it grows again: a new problem.
    again.session("fang", 20_000);
    again.tick(1);
    expect(again.problems).toHaveLength(1);
  });

  it("says nothing for a role without enough sessions in its baseline", () => {
    const t = setup();
    t.session("judge", 1000);
    t.tick(30);
    t.session("judge", 9000);
    t.tick(1);
    expect(t.problems).toEqual([]);
  });
});
