import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";
import { MemoryIncidentIssues } from "../incidents";
import { HEART_PROBLEM_DETECTOR, useProblemIssues } from "./incidents";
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

  it("tells a repeat nothing while its incident is open, even an hour later", async () => {
    const a = alerts();
    for (const n of [1, 2, 3])
      await a.t.heart.reportProblem(new Error(`write of card APP-${n} failed`), "outbox");
    a.advance(61 * 60 * 1000);
    await a.t.heart.reportProblem(new Error("write of card APP-4 failed"), "outbox");
    await a.t.heart.eventConsumers.idle();
    expect(a.count().map((n) => n.title)).toEqual(["Problem in outbox"]);
    const [incident] = a.t.heart.incidents.open().filter((i) => i.detector === HEART_PROBLEM_DETECTOR);
    expect(incident?.count).toBe(4);
  });

  it("tells the problem again once its incident resolved and it comes back", async () => {
    const a = alerts();
    await a.t.heart.reportProblem(new Error("write of card APP-1 failed"), "outbox");
    a.advance(61 * 60 * 1000);
    a.t.heart.incidents.follow({ raised: [], cleared: [] }, []);
    await a.t.heart.reportProblem(new Error("write of card APP-2 failed"), "outbox");
    await a.t.heart.eventConsumers.idle();
    expect(a.count().map((n) => n.title)).toEqual([
      "Problem in outbox",
      "Incident resolved: Problem in outbox",
      "Problem in outbox",
    ]);
  });

  it("tells a problem that comes back within the hour of its alert, once its incident resolved", async () => {
    const a = alerts();
    await a.t.heart.reportProblem(new Error("write of card APP-1 failed"), "outbox");
    a.advance(31 * 60 * 1000);
    a.t.heart.incidents.follow({ raised: [], cleared: [] }, []);
    await a.t.heart.reportProblem(new Error("write of card APP-2 failed"), "outbox");
    await a.t.heart.eventConsumers.idle();
    expect(
      a
        .count()
        .map((n) => n.title)
        .sort(),
    ).toEqual([
      "Incident (warning): Problem in outbox",
      "Incident resolved: Problem in outbox",
      "Problem in outbox",
    ]);
  });

  it("tells a problem reopened from mitigated whose alert the hour held back", async () => {
    const a = alerts();
    await a.t.heart.reportProblem(new Error("write of card APP-1 failed"), "outbox");
    const [incident] = a.t.heart.incidents.open().filter((i) => i.detector === HEART_PROBLEM_DETECTOR);
    a.t.heart.incidents.mark(incident?.id ?? 0, "mitigated");
    a.advance(5 * 60 * 1000);
    await a.t.heart.reportProblem(new Error("write of card APP-2 failed"), "outbox");
    await a.t.heart.eventConsumers.idle();
    expect(
      a
        .count()
        .map((n) => n.title)
        .sort(),
    ).toEqual([
      "Incident mitigated: Problem in outbox",
      "Incident open: Problem in outbox",
      "Problem in outbox",
    ]);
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

  it("still feeds the burst watch with a reported problem's repeats", async () => {
    const a = alerts();
    const seen: string[] = [];
    heldProblemWatch.set(a.t.heart, { seen: (text) => seen.push(text) });
    for (let i = 0; i < 3; i++) await a.t.heart.reportProblem(new Error("the same failure"), "tick");
    expect(seen).toEqual(Array(2).fill("Problem in tick: the same failure"));
  });
});

describe("heart problems through the incidents service (boros#1070)", () => {
  it("turns a burst of one heart problem into one issue and only the notifications of its state changes", async () => {
    let clock = new Date("2026-12-11T10:00:00.000Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    const project = {
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
    };
    t.heart.projects.upsert(project);
    const issues = new MemoryIncidentIssues((_issue, card) => void t.backend.createCard(project, card));
    useProblemIssues(t.heart, () => issues);
    const failure = (n: number) => {
      const e = new Error(`Path is a directory: rm returned EISDIR /x/${n}/.claude`);
      e.stack = `Error: Path is a directory\n    at StatusBoard.write (${join(t.paths.repo, "apps/heart/src/status/board.ts")}:102:44)`;
      return e;
    };
    for (let n = 1; n <= 20; n++) {
      await t.heart.reportProblem(failure(n), "status files");
      clock = new Date(clock.getTime() + 1000);
    }
    const [incident] = t.heart.incidents.open().filter((i) => i.detector === HEART_PROBLEM_DETECTOR);
    expect(incident?.count).toBe(20);
    clock = new Date(clock.getTime() + 31 * 60 * 1000);
    t.heart.incidents.follow({ raised: [], cleared: [] }, []);
    await t.heart.eventConsumers.idle();
    await t.heart.idle();

    expect(issues.issues).toHaveLength(1);
    const fixes = [...t.backend.cards.values()].filter(
      (c) => c.project === "boros" && c.id.startsWith("FIX-"),
    );
    expect(fixes).toHaveLength(1);
    expect(fixes[0]?.issue?.number).toBe(issues.issues[0]?.number);
    expect(issues.issues[0]?.comments.some((c) => c.startsWith("Resolved:"))).toBe(true);
    const told = t.heart.notifier.list().filter((n) => n.event === "heart.problem");
    expect(told.map((n) => n.title).sort()).toEqual([
      "Incident resolved: Problem in status files",
      "Problem in status files",
    ]);
  });
});
