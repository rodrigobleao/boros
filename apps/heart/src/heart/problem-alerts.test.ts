import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";
import { heldProblemWatch } from "./problems";

afterEach(stopHeart);

describe("heart.problem alerts (FIX-224)", () => {
  function alerts() {
    let clock = new Date("2026-12-11T10:00:00.000Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    return {
      t,
      advance: (ms: number) => {
        clock = new Date(clock.getTime() + ms);
      },
      count: () => t.heart.notifier.list().filter((n) => n.event === "heart.problem"),
    };
  }

  it("collapses the same cause repeating into one alert", async () => {
    const a = alerts();
    for (const n of [1, 2, 3])
      await a.t.heart.reportProblem(new Error(`write of card APP-${n} failed`), "outbox");
    expect(a.count()).toHaveLength(1);
  });

  it("tells again, with the count, once the window passes", async () => {
    const a = alerts();
    for (const n of [1, 2, 3])
      await a.t.heart.reportProblem(new Error(`write of card APP-${n} failed`), "outbox");
    a.advance(61 * 60 * 1000);
    await a.t.heart.reportProblem(new Error("write of card APP-4 failed"), "outbox");
    const all = a.count();
    expect(all).toHaveLength(2);
    expect(all.some((n) => n.body.includes("(3 times since"))).toBe(true);
  });

  it("keeps different causes apart", async () => {
    const a = alerts();
    await a.t.heart.reportProblem(new Error("first thing broke"), "outbox");
    await a.t.heart.reportProblem(new Error("second thing broke"), "outbox");
    expect(a.count()).toHaveLength(2);
  });

  it("still feeds the burst watch with a repeat it holds back", () => {
    const a = alerts();
    const seen: string[] = [];
    heldProblemWatch.set(a.t.heart, { seen: (text) => seen.push(text) });
    for (let i = 0; i < 3; i++) a.t.heart.notify("heart.problem", "Problem in tick", "the same failure");
    expect(a.count()).toHaveLength(1);
    expect(seen).toEqual(Array(2).fill("Problem in tick: the same failure"));
  });
});
