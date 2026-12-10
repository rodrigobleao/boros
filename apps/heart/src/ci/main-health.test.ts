import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { MainHealthStore, RERUN_GRACE_MS } from "./main-health";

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
