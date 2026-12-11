import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LadderStep } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { SettingsStore } from "../settings/store";
import { MemoryStepJournal } from "./journal";
import { Supervisor } from "./supervisor";
import type { ProcessInfo, ProcessTable, SupervisionSettings } from "./types";

const MINUTE = 60_000;
const brain = join(import.meta.dirname, "../../../../brain");

/** A process table the test edits: pid -> what the machine shows now. */
class FakeProcesses implements ProcessTable {
  readonly table = new Map<number, ProcessInfo>();

  read(pid: number): ProcessInfo | null {
    const p = this.table.get(pid);
    return p ? { ...p } : null;
  }

  spawn(pid: number, startedAt: number): void {
    this.table.set(pid, { pid, startedAt, cpuMs: 0 });
  }

  burn(pid: number, ms: number): void {
    const p = this.table.get(pid);
    if (p) p.cpuMs += ms;
  }

  exit(pid: number): void {
    this.table.delete(pid);
  }
}

const LIMITS: SupervisionSettings = { stallMinutes: 20, toolStallMinutes: 15, attemptCapMinutes: 240 };

function setup(limits: SupervisionSettings = LIMITS) {
  let now = Date.parse("2026-12-10T10:00:00Z");
  const processes = new FakeProcesses();
  const journal = new MemoryStepJournal();
  const sup = new Supervisor({ clock: () => now, processes, settings: () => limits, journal });
  sup.start("A-1");
  const later = (minutes: number) => {
    now += minutes * MINUTE;
  };
  const state = () => sup.tick("A-1").observation.state;
  const steps = (): LadderStep[] => journal.steps("A-1").map((s) => s.step);
  return { sup, processes, journal, later, state, steps };
}

describe("attempt states", () => {
  it("is working while its agent sends events", () => {
    const t = setup();
    t.later(19);
    t.sup.event("A-1");
    t.later(19);
    expect(t.state()).toBe("working");
  });

  it("is waiting-model while it waits for the model's answer", () => {
    const t = setup();
    t.sup.activity("A-1", { kind: "model" });
    t.later(5);
    expect(t.state()).toBe("waiting-model");
  });

  it("is running-tool while a tool's process runs", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    t.later(1);
    expect(t.state()).toBe("running-tool");
  });

  it("is waiting-quota, waiting-network and waiting-user however long the wait lasts", () => {
    const t = setup();
    const seen: string[] = [];
    for (const kind of ["quota", "network", "user"] as const) {
      t.sup.activity("A-1", { kind });
      t.later(600);
      seen.push(t.state());
    }
    expect(seen).toEqual(["waiting-quota", "waiting-network", "waiting-user"]);
    expect(t.steps()).toEqual([]);
  });

  it("is stalled after stallMinutes without an event", () => {
    const t = setup();
    t.later(20);
    expect(t.state()).toBe("stalled");
  });

  it("is stalled after stallMinutes waiting for a model that never answers", () => {
    const t = setup();
    t.sup.activity("A-1", { kind: "model" });
    t.later(20);
    expect(t.state()).toBe("stalled");
  });

  it("starts the stall clock again when a wait ends", () => {
    const t = setup();
    t.sup.activity("A-1", { kind: "user" });
    t.later(60);
    t.sup.activity("A-1", { kind: "working" });
    t.later(19);
    expect(t.state()).toBe("working");
  });

  it("never stalls when stallMinutes is 0", () => {
    const t = setup({ ...LIMITS, stallMinutes: 0 });
    t.later(600);
    expect(t.state()).toBe("working");
  });
});

describe("tools", () => {
  it("never stalls a 30-minute tool whose CPU advances", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    const seen = new Set<string>();
    for (let m = 0; m < 30; m++) {
      t.later(1);
      t.processes.burn(42, 500);
      seen.add(t.state());
    }
    expect([...seen]).toEqual(["running-tool"]);
    expect(t.steps()).toEqual([]);
  });

  it("never stalls a 30-minute tool whose output grows without CPU", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    const seen = new Set<string>();
    for (let m = 1; m <= 30; m++) {
      t.later(1);
      t.sup.output("A-1", m * 100);
      seen.add(t.state());
    }
    expect([...seen]).toEqual(["running-tool"]);
  });

  it("stalls a tool with no CPU and no output for toolStallMinutes", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    t.later(14);
    expect(t.state()).toBe("running-tool");
    t.later(1);
    expect(t.state()).toBe("stalled");
  });

  it("does not count output that did not grow as progress", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    t.sup.output("A-1", 100);
    t.later(10);
    t.sup.output("A-1", 100);
    t.later(5);
    expect(t.state()).toBe("stalled");
  });

  it("never mistakes a reused pid (same pid, other start time) for the tool", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    t.processes.exit(42);
    t.processes.spawn(42, 2000);
    t.processes.burn(42, 10_000);
    t.later(1);
    const tick = t.sup.tick("A-1");
    expect(tick.observation).toMatchObject({ state: "stalled", lost: true });
    expect(tick.decision.step).toBe("kill-and-resume");
  });
});

describe("ladder", () => {
  it("nudges, then kills and resumes, then escalates a stalled attempt", () => {
    const t = setup();
    t.later(20);
    t.state();
    t.later(20);
    t.state();
    t.later(20);
    t.state();
    expect(t.steps()).toEqual(["nudge", "kill-and-resume", "escalate"]);
  });

  it("gives a nudged attempt as long again before the next step", () => {
    const t = setup();
    t.later(20);
    t.state();
    t.later(19);
    expect(t.state()).toBe("working");
    expect(t.steps()).toEqual(["nudge"]);
  });

  it("starts over at the nudge when the attempt progressed after a step", () => {
    const t = setup();
    t.later(20);
    t.state();
    t.later(1);
    t.sup.event("A-1");
    t.later(20);
    t.state();
    expect(t.steps()).toEqual(["nudge", "nudge"]);
  });

  it("takes no step after an escalation", () => {
    const t = setup();
    for (let i = 0; i < 5; i++) {
      t.later(20);
      t.state();
    }
    expect(t.steps()).toEqual(["nudge", "kill-and-resume", "escalate"]);
  });

  it("resumes with a wrap-up at the first attempt cap and escalates at the second", () => {
    const t = setup();
    for (let m = 0; m < 240; m += 10) {
      t.later(10);
      t.sup.event("A-1");
      t.state();
    }
    expect(t.steps()).toEqual(["resume-with-wrap-up"]);
    for (let m = 0; m < 240; m += 10) {
      t.later(10);
      t.sup.event("A-1");
      t.state();
    }
    expect(t.steps()).toEqual(["resume-with-wrap-up", "escalate"]);
  });

  it("does not count waits toward the attempt cap", () => {
    const t = setup();
    t.sup.activity("A-1", { kind: "quota" });
    t.later(600);
    t.sup.activity("A-1", { kind: "working" });
    t.later(10);
    expect(t.sup.tick("A-1").observation).toMatchObject({ overCap: false, activeMs: 10 * MINUTE });
  });

  it("kills and resumes an attempt whose tool's process is lost, without a nudge", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    t.later(1);
    t.processes.exit(42);
    const tick = t.sup.tick("A-1");
    expect(tick.decision.step).toBe("kill-and-resume");
    expect(t.steps()).toEqual(["kill-and-resume"]);
  });

  it("escalates a process lost again right after a kill-and-resume", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    t.processes.exit(42);
    t.state();
    t.sup.activity("A-1", { kind: "tool", pid: 43 });
    t.state();
    expect(t.steps()).toEqual(["kill-and-resume", "escalate"]);
  });

  it("kills a stalled tool without a nudge (HEART-122)", () => {
    const t = setup();
    t.processes.spawn(42, 1000);
    t.sup.activity("A-1", { kind: "tool", pid: 42 });
    t.later(15);
    const tick = t.sup.tick("A-1");
    expect(tick.observation).toMatchObject({ state: "stalled", tool: true, lost: false });
    expect(tick.decision).toEqual({ step: "kill-and-resume", reason: expect.stringContaining("no CPU") });
  });

  it("escalates instead of killing an attempt that must report a process and reported none (HEART-122)", () => {
    const t = setup();
    t.sup.start("A-2", { requireProcess: true });
    t.later(20);
    expect(t.sup.tick("A-2").decision.step).toBe("nudge");
    t.later(20);
    const tick = t.sup.tick("A-2");
    expect(tick.observation.killable).toBe(false);
    expect(tick.decision).toEqual({ step: "escalate", reason: expect.stringContaining("no process") });
  });

  it("kills and resumes an attempt that reported its agent's process once it is known (HEART-122)", () => {
    const t = setup();
    t.sup.start("A-2", { requireProcess: true });
    t.processes.spawn(7, 500);
    t.sup.agent("A-2", 7);
    t.later(20);
    t.sup.tick("A-2");
    t.later(20);
    expect(t.sup.tick("A-2").decision.step).toBe("kill-and-resume");
  });

  it("loses an attempt whose agent's process exited, without a nudge (HEART-122)", () => {
    const t = setup();
    t.processes.spawn(7, 500);
    t.sup.agent("A-1", 7);
    t.later(1);
    t.processes.exit(7);
    expect(t.sup.agentLost("A-1")).toBe(true);
    const tick = t.sup.tick("A-1");
    expect(tick.observation).toMatchObject({ state: "stalled", lost: true });
    expect(tick.decision.step).toBe("kill-and-resume");
  });

  it("records each step on its own attempt with the state and reason", () => {
    const t = setup();
    t.sup.start("A-2");
    t.later(20);
    t.state();
    expect(t.journal.steps("A-1")).toEqual([
      expect.objectContaining({
        attempt: "A-1",
        step: "nudge",
        state: "stalled",
        reason: expect.any(String),
      }),
    ]);
    expect(t.journal.steps("A-2")).toEqual([]);
  });

  it("refuses to sample an attempt it does not supervise", () => {
    const t = setup();
    t.sup.end("A-1");
    expect(() => t.sup.tick("A-1")).toThrow(/not supervised/);
  });
});

describe("settings", () => {
  it("ships supervision.stallMinutes, toolStallMinutes and attemptCapMinutes in brain/defaults.yaml", () => {
    const dir = tempDir("supervision");
    const s = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(dir, "settings.yaml"),
      changelogFile: join(dir, "changelog.jsonl"),
    });
    expect(s.get().supervision).toEqual({ stallMinutes: 20, toolStallMinutes: 15, attemptCapMinutes: 240 });
  });

  it("loads an older settings file's cards.stallMinutes as supervision.stallMinutes (HEART-122)", () => {
    const dir = tempDir("supervision");
    writeFileSync(join(dir, "settings.yaml"), "cards:\n  stallMinutes: 7\n  budgetAlert: 0.9\n");
    const s = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(dir, "settings.yaml"),
      changelogFile: join(dir, "changelog.jsonl"),
    });
    expect(s.get().supervision.stallMinutes).toBe(7);
    expect(s.get().cards.budgetAlert).toBe(0.9);
    expect(s.get().cards).not.toHaveProperty("stallMinutes");
  });

  it("moves a patch's cards.stallMinutes to supervision.stallMinutes, unless the patch sets that too (HEART-122)", () => {
    const dir = tempDir("supervision");
    const s = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(dir, "settings.yaml"),
      changelogFile: join(dir, "changelog.jsonl"),
    });
    s.update({ cards: { stallMinutes: 3 } });
    expect(s.get().supervision.stallMinutes).toBe(3);
    s.update({ cards: { stallMinutes: 4 }, supervision: { stallMinutes: 5 } });
    expect(s.get().supervision.stallMinutes).toBe(5);
  });
});
