import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { INFRA_RERUN_WAIT_MS, infraRerunWait, MainHealthStore, RERUN_GRACE_MS } from "./main-health";

const failure = { summary: "Failing: `check`.", details: "boom" };

function store() {
  let clock = new Date("2026-12-09T10:00:00.000Z");
  const s = new MainHealthStore(new Db(":memory:"), () => clock);
  const later = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  return { s, later };
}

describe("main's health", () => {
  it("suspects a failure on a green main before calling it red", () => {
    const { s } = store();
    expect(s.observe("app", "web", "a", "success")).toEqual({ kind: "green", closed: null });
    expect(s.observe("app", "web", "b", "failure")).toEqual({ kind: "suspect", sha: "b", lastGreen: "a" });
    expect(s.incident("app", "web")).toBeNull();
  });

  it("opens the incident when the re-run of the failed jobs fails again", () => {
    const { s } = store();
    s.observe("app", "web", "a", "success");
    s.rerunning("app", "web", "b", "a", failure);
    expect(s.observe("app", "web", "b", "failure")).toEqual({ kind: "none" });
    s.observe("app", "web", "b", "pending");
    const event = s.observe("app", "web", "b", "failure");
    expect(event.kind).toBe("red");
    expect(s.incident("app", "web")).toMatchObject({
      sha: "b",
      lastGreen: "a",
      fixCard: null,
      notified: false,
    });
    expect(s.incidents().map((i) => `${i.project}/${i.repo}`)).toEqual(["app/web"]);
  });

  it("counts a failure as confirmed when no re-run shows up within the grace time", () => {
    const { s, later } = store();
    s.rerunning("app", "web", "b", null, failure);
    later(RERUN_GRACE_MS);
    expect(s.observe("app", "web", "b", "failure").kind).toBe("red");
  });

  it("calls a failure that passes on its re-run flaky, and opens nothing", () => {
    const { s } = store();
    s.rerunning("app", "web", "b", "a", failure);
    const event = s.observe("app", "web", "b", "success");
    expect(event).toMatchObject({ kind: "flaky", state: { sha: "b", failure } });
    expect(s.get("app", "web")).toEqual({ phase: "green", sha: "b" });
  });

  it("closes the incident once main is green, and keeps it across a new store", () => {
    const db = new Db(":memory:");
    const s = new MainHealthStore(db);
    s.openNow("app", "web", "b", "a", failure);
    expect(new MainHealthStore(db).incident("app", "web")?.sha).toBe("b");
    expect(s.observe("app", "web", "c", "failure")).toEqual({ kind: "none" });
    expect(s.incident("app", "web")?.head).toBe("c");
    const event = s.observe("app", "web", "d", "success");
    expect(event).toMatchObject({ kind: "green", closed: { sha: "b" } });
    expect(s.incident("app", "web")).toBeNull();
  });
});

describe("main's infrastructure failures (boros#1449)", () => {
  it("reruns at once, then after a wait that doubles, and holds once the reruns are spent", () => {
    const { s, later } = store();
    s.observe("app", "web", "a", "success");
    const first = s.observeInfra("app", "web", "b", "not_started: no step ran", 2);
    expect(first).toMatchObject({ kind: "infra_rerun", state: { sha: "b", lastGreen: "a", reruns: 0 } });
    s.infraRerunning("app", "web", "b");
    later(INFRA_RERUN_WAIT_MS - 1);
    expect(s.observeInfra("app", "web", "b", "x", 2)).toEqual({ kind: "none" });
    later(1);
    expect(s.observeInfra("app", "web", "b", "x", 2).kind).toBe("infra_rerun");
    s.infraRerunning("app", "web", "b");
    later(INFRA_RERUN_WAIT_MS);
    expect(s.observeInfra("app", "web", "b", "x", 2)).toEqual({ kind: "none" });
    later(INFRA_RERUN_WAIT_MS);
    expect(s.observeInfra("app", "web", "b", "x", 2)).toMatchObject({
      kind: "infra_exhausted",
      state: { reruns: 2, exhausted: true },
    });
    expect(s.infraHold("app", "web")).toMatchObject({ sha: "b", exhausted: true });
    expect(s.observeInfra("app", "web", "b", "x", 2)).toEqual({ kind: "none" });
    expect(s.incident("app", "web")).toBeNull();
    expect(infraRerunWait(3)).toBe(4 * INFRA_RERUN_WAIT_MS);
  });

  it("holds at once when ci.infraReruns is 0", () => {
    const { s } = store();
    expect(s.observeInfra("app", "web", "b", "x", 0).kind).toBe("infra_exhausted");
  });

  it("lifts the hold once main's CI passes", () => {
    const { s } = store();
    s.observeInfra("app", "web", "b", "x", 0);
    expect(s.observe("app", "web", "b", "success")).toEqual({ kind: "green", closed: null });
    expect(s.infraHold("app", "web")).toBeNull();
  });

  it("suspects a project failure that follows an infrastructure failure, keeping the last green main", () => {
    const { s } = store();
    s.observe("app", "web", "a", "success");
    s.observeInfra("app", "web", "b", "x", 3);
    expect(s.observe("app", "web", "b", "failure")).toEqual({ kind: "suspect", sha: "b", lastGreen: "a" });
  });
});
