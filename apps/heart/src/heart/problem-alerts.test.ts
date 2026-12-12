import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";
import { heldProblemWatch } from "./problems";

afterEach(stopHeart);

describe("heart.problem alerts (FIX-224, HEART-158)", () => {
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

  it("tells nobody about repeats of an open problem, only raising its incident's count (HEART-158)", async () => {
    const a = alerts();
    for (const n of [1, 2, 3])
      await a.t.heart.reportProblem(new Error(`write of card APP-${n} failed`), "outbox");
    a.advance(20 * 60 * 1000);
    await a.t.heart.reportProblem(new Error("write of card APP-4 failed"), "outbox");
    expect(a.count()).toHaveLength(1);
    expect(a.t.heart.incidents.open()).toEqual([expect.objectContaining({ count: 4, state: "open" })]);
  });

  it("tells again once the problem resolved and then came back (HEART-158)", async () => {
    const a = alerts();
    await a.t.heart.reportProblem(new Error("write of card APP-1 failed"), "outbox");
    a.advance(31 * 60 * 1000);
    await a.t.heart.tick();
    await a.t.heart.reportProblem(new Error("write of card APP-2 failed"), "outbox");
    expect(
      a
        .count()
        .map((n) => n.title)
        .sort(),
    ).toEqual(["Problem in outbox", "Problem in outbox", "Problem in outbox: resolved"]);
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
