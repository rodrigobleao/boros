import { join } from "node:path";
import type { EventName, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { SettingsStore } from "../settings/store";
import { SAME_RUN_MS } from "./breakers";
import { Safety } from "./safety";

const brain = join(import.meta.dirname, "../../../../brain");

/** The thresholds brain/defaults.yaml ships. */
function shipped(): Settings["safety"] {
  const dir = tempDir("breakers");
  return new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(dir, "settings.yaml"),
    changelogFile: join(dir, "changelog.jsonl"),
  }).get().safety;
}

function safety(start = Date.parse("2026-12-10T10:00:00Z")) {
  let now = start;
  const kv = new Map<string, string>();
  const notes: Array<{ project: string; title: string; detail: string }> = [];
  const notifications: Array<{ event: EventName; title: string; body: string }> = [];
  const s = new Safety({
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    now: () => new Date(now),
    settings: shipped,
    projects: () => ["app"],
    running: () => [],
    abort: () => {},
    eating: () => false,
    resumeEat: () => {},
    record: (project, note) => notes.push({ project, ...note }),
    notify: (event, title, body) => notifications.push({ event, title, body }),
    changed: () => {},
  });
  const later = (ms: number) => {
    now += ms;
  };
  return { s, notes, notifications, later };
}

const MIN = 60_000;

describe("a project's circuit breaker", () => {
  it("opens after 3 consecutive red CI runs, holds new cards and notifies breaker.opened with the cause", () => {
    const { s, notifications, later } = safety();
    for (const card of ["APP-1", "APP-2", "APP-3"]) {
      expect(s.startHold("app")).toBeNull();
      s.ci("app", card, "failure");
      later(SAME_RUN_MS);
    }
    expect(s.breakers.view("app").state).toBe("open");
    expect(s.startHold("app")).toMatch(/circuit breaker.*3 consecutive red CI runs/);
    expect(notifications).toEqual([
      expect.objectContaining({
        event: "breaker.opened",
        body: expect.stringContaining("3 consecutive red CI runs"),
      }),
    ]);
  });

  it("counts a red run read twice once, and a green run ends the streak", () => {
    const { s, later } = safety();
    s.ci("app", "APP-1", "failure");
    s.ci("app", "APP-1", "failure");
    s.ci("app", "APP-2", "failure");
    s.ci("app", "APP-3", "success");
    s.ci("app", "APP-4", "failure");
    later(SAME_RUN_MS);
    s.ci("app", "APP-4", "failure");
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("opens after 2 consecutive cards blocked by exhausted review rounds", () => {
    const { s } = safety();
    s.blocked("app", "APP-1", "review_exhausted", "t1");
    expect(s.breakers.view("app").state).toBe("closed");
    s.blocked("app", "APP-2", "review_exhausted", "t2");
    expect(s.breakers.view("app").state).toBe("open");
    expect(s.breakers.view("app").cause).toMatch(/exhausted review rounds/);
  });

  it("opens after 3 consecutive cards blocked for ci_failed, review_exhausted or crash", () => {
    const { s } = safety();
    s.blocked("app", "APP-1", "ci_failed", "t1");
    s.blocked("app", "APP-2", "crash", "t2");
    expect(s.breakers.view("app").state).toBe("closed");
    s.blocked("app", "APP-3", "ci_failed", "t3");
    expect(s.breakers.view("app").state).toBe("open");
  });

  it("never counts conflict, ci_cancelled or out_of_scope blocks", () => {
    const { s } = safety();
    s.blocked("app", "APP-1", "ci_failed", "t1");
    s.blocked("app", "APP-2", "conflict", "t2");
    s.blocked("app", "APP-3", "ci_cancelled", "t3");
    s.blocked("app", "APP-4", "out_of_scope", "t4");
    s.blocked("app", "APP-5", "quota_loop", "t5");
    s.blocked("app", "APP-6", "crash", "t6");
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("ends a streak when a card merges", () => {
    const { s } = safety();
    s.blocked("app", "APP-1", "ci_failed", "t1");
    s.blocked("app", "APP-2", "ci_failed", "t2");
    s.merged("app", "APP-3");
    s.blocked("app", "APP-4", "ci_failed", "t4");
    expect(s.breakers.view("app").state).toBe("closed");
  });

  it("lets exactly one card start after its cool-down, and that card's merge closes it", () => {
    const { s, later } = safety();
    for (const t of ["t1", "t2"]) s.blocked("app", `APP-${t}`, "review_exhausted", t);
    later(30 * MIN - 1);
    expect(s.startHold("app")).not.toBeNull();
    later(1);
    expect(s.breakers.view("app").state).toBe("half_open");
    expect(s.startHold("app")).toBeNull();
    s.started("app", "APP-9");
    expect(s.startHold("app")).toMatch(/APP-9 is its one try/);
    s.merged("app", "APP-9");
    expect(s.breakers.view("app").state).toBe("closed");
    expect(s.startHold("app")).toBeNull();
  });

  it("opens again with double the cool-down when the half-open card fails, up to 4 hours", () => {
    const { s, later } = safety();
    for (const t of ["t1", "t2"]) s.blocked("app", `APP-${t}`, "review_exhausted", t);
    const cooldowns: number[] = [];
    for (let i = 0; i < 5; i++) {
      const v = s.breakers.view("app");
      const wait = Date.parse(v.halfOpenAt ?? "") - Date.parse(v.openedAt ?? "");
      cooldowns.push(wait / MIN);
      later(wait);
      s.started("app", `TRY-${i}`);
      // Any failure of the try counts, even a cause that never opens a closed breaker.
      s.blocked("app", `TRY-${i}`, "conflict", `try-${i}`);
    }
    expect(cooldowns).toEqual([30, 60, 120, 240, 240]);
    expect(s.breakers.view("app").state).toBe("open");
  });

  it("is closed by hand", () => {
    const { s, notes } = safety();
    for (const t of ["t1", "t2"]) s.blocked("app", `APP-${t}`, "review_exhausted", t);
    expect(s.closeBreaker("app")).toMatch(/is closed/);
    expect(s.breakers.view("app")).toEqual({
      state: "closed",
      cause: null,
      openedAt: null,
      halfOpenAt: null,
      trial: null,
    });
    expect(notes.map((n) => n.title)).toEqual(["Circuit breaker opened", "Circuit breaker closed"]);
  });
});

describe("the kill switch", () => {
  it("records every engage and release in the covered projects' digests", () => {
    const { s, notes } = safety();
    s.engage("app", "a bad deploy");
    s.release("app");
    s.engage(null, "everything stops");
    s.release(null);
    expect(notes.map((n) => n.title)).toEqual([
      "Kill switch engaged for app",
      "Kill switch released for app",
      "Kill switch engaged globally",
      "Kill switch released globally",
    ]);
  });
});
