import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { worktreeFolder } from "../provisioning/worktrees";
import type { PowerReading } from "../scheduler/power";
import { batteryCheckpointDone, TurnGateHolders } from "./power-watch";

afterEach(() => stopHeart());

const battery = (percent: number): PowerReading => ({ source: "battery", percent });
const AC: PowerReading = { source: "ac" };

/** A heart whose power port is a fake (`power.now`), with one Ready card APP-1. */
function powered(respond: Parameters<typeof setup>[0]["respond"]) {
  const power = { now: AC as PowerReading };
  const t = setup({ respond, writes: { "src/a.ts": "a\n" } });
  t.heart.d.power = () => power.now;
  t.settings.update({ quality: { approvalRisks: [] } });
  t.backend.cards.set(
    "app/APP-1",
    Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-01T00:00:00Z" }),
  );
  return { ...t, power };
}

const done = (opts: { level?: string }) =>
  opts.level === "investigator" ? approve : report("done", { lessons: [] });

describe("battery hold (boros#1555)", () => {
  it("starts no new card under batteryMinPercent and names the battery level as the hold's reason", async () => {
    const t = powered(done);
    t.power.now = battery(12);
    await t.heart.cards(t.heart.projects.list()[0] ?? never());
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-1")).toBe(false);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
    const card = t.heart.cachedCard("app", "APP-1") ?? never();
    expect(t.heart.cardHold("app", card)).toContain("battery at 12%");
    const bite = await t.heart.command("app", "bite", "APP-1");
    expect(bite).toContain("battery at 12%");
    expect(t.heart.running.has("app/APP-1")).toBe(false);
  });

  it("starts new cards again by itself once AC power returns", async () => {
    const t = powered(done);
    t.power.now = battery(12);
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    expect(t.heart.running.has("app/APP-1")).toBe(false);
    t.power.now = AC;
    await t.heart.tick();
    await until(() => t.backend.cards.get("app/APP-1")?.status === "done");
  });

  it("checkpoints and pauses a running card, which resumes once the charge rises above the threshold", async () => {
    let turns = 0;
    let t: ReturnType<typeof powered> | null = null;
    t = powered((opts, _text, turn) => {
      if (opts.level === "investigator") return approve;
      turns++;
      if (turn === 0 && t) {
        // The battery runs low during the fang's first turn, which ends without a report.
        t.power.now = battery(15);
        void t.heart.tick();
        return "Still working.";
      }
      return report("done", { lessons: [] });
    });
    const h = t;
    await h.heart.command("app", "bite", "APP-1");
    await until(() => h.heart.batteryHold() !== null && h.heart.runner.turnGate !== null);
    const worktree = join(h.paths.worktrees, "app", worktreeFolder("APP-1"));
    await until(() => {
      try {
        return execFileSync("git", ["log", "--format=%s"], { cwd: worktree, encoding: "utf8" }).includes(
          "checkpoint on low battery",
        );
      } catch {
        return false;
      }
    });
    // Paused at the turn gate: no second turn while the battery stays low.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(turns).toBe(1);
    expect(h.heart.running.has("app/APP-1")).toBe(true);
    h.power.now = battery(25);
    await h.heart.tick();
    expect(h.heart.runner.turnGate).toBeNull();
    await until(() => h.backend.cards.get("app/APP-1")?.status === "done");
    expect(turns).toBeGreaterThanOrEqual(2);
  });

  it("leaves a card awaiting approval uncommitted when the battery runs low", async () => {
    const t = setup({ respond: done, writes: { "src/a.ts": "a\n" } });
    const power = { now: AC as PowerReading };
    t.heart.d.power = () => power.now;
    t.backend.cards.set(
      "app/APP-1",
      Card.parse({
        // Irreversible (publishing outside): only such a card waits for the user (boros#156).
        ...newCard("APP-1", { title: "Publish the package to npm", risk: "high" }),
        project: "app",
        status: "ready",
        createdAt: "2026-12-01T00:00:00Z",
      }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.backend.cards.get("app/APP-1")?.status === "awaiting_approval");
    const worktree = join(t.paths.worktrees, "app", worktreeFolder("APP-1"));
    writeFileSync(join(worktree, "stray.txt"), "left by a tool after the approval was asked\n");
    power.now = battery(10);
    await t.heart.tick();
    await until(() => t.heart.batteryHold() !== null);
    // The checkpoint runs in the background: wait until it has gone through the cards.
    await batteryCheckpointDone(t.heart);
    const log = execFileSync("git", ["log", "--format=%s"], { cwd: worktree, encoding: "utf8" });
    expect(log).not.toContain("checkpoint on low battery");
  });

  it("leaves a broken worktree uncommitted when the battery runs low", async () => {
    let t: ReturnType<typeof powered> | null = null;
    let gitFile = "";
    let pointer = "";
    t = powered((opts, _text, turn) => {
      if (opts.level === "investigator") return approve;
      if (turn === 0 && t) {
        // The worktree's repository goes missing and the battery runs low during the fang's first turn.
        gitFile = join(t.paths.worktrees, "app", worktreeFolder("APP-1"), ".git");
        pointer = readFileSync(gitFile, "utf8");
        writeFileSync(gitFile, "gitdir: ../gone/.git/worktrees/wt\n");
        t.power.now = battery(15);
        void t.heart.tick();
        return "Still working.";
      }
      return report("done", { lessons: [] });
    });
    const h = t;
    const kept: string[] = [];
    const keepWork = h.heart.runner.keepWork.bind(h.heart.runner);
    h.heart.runner.keepWork = (...args: Parameters<typeof keepWork>) => {
      kept.push(args[1]);
      return keepWork(...args);
    };
    await h.heart.command("app", "bite", "APP-1");
    await until(() => h.heart.batteryHold() !== null && h.heart.runner.turnGate !== null);
    await until(() => !h.heart.runner.turnsRunning().includes("app/APP-1"));
    // The checkpoint polls for the turn's end once a second: give it time to reach the card.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(kept.filter((message) => message.includes("checkpoint on low battery"))).toEqual([]);
    expect(h.logged.filter((l) => l.includes("battery checkpoint"))).toEqual([]);
    writeFileSync(gitFile, pointer);
  });

  it("never changes the eat state: an eat stays on, a bask or a stopped eat stays as set", async () => {
    const t = powered(done);
    t.power.now = battery(5);
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    await t.heart.tick();
    expect(t.heart.economy.eatState("app").state).toBe("eating");
    // An eat paused for quota stays paused.
    t.heart.economy.setEat("app", "paused", "usage");
    await t.heart.tick();
    expect(t.heart.economy.eatState("app")).toEqual({ state: "paused", reason: "usage" });
    // A bask stays a bask, also once AC power returns: the hold never turns an eat back on.
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.command("app", "bask");
    await t.heart.tick();
    expect(t.heart.economy.eatState("app")).toEqual({ state: "paused", reason: "bask" });
    t.power.now = AC;
    await t.heart.tick();
    expect(t.heart.economy.eatState("app")).toEqual({ state: "paused", reason: "bask" });
    // An eat that is off stays off through a hold and its end.
    t.heart.economy.setEat("app", "idle", null);
    t.power.now = battery(5);
    await t.heart.tick();
    t.power.now = AC;
    await t.heart.tick();
    expect(t.heart.economy.eatState("app").state).toBe("idle");
    expect(t.heart.running.has("app/APP-1")).toBe(false);
  });

  it("watches no battery in a heart built without a power port, as every test heart is", async () => {
    const t = setup({ respond: done });
    expect(t.heart.d.power).toBeUndefined();
    await t.heart.tick();
    expect(t.heart.batteryHold()).toBeNull();
    expect(t.heart.runner.turnGate).toBeNull();
    expect(t.logged.filter((l) => l.includes("power"))).toEqual([]);
  });

  it("holds nothing and logs one warning when the power source cannot be read", async () => {
    const t = powered(done);
    t.power.now = { source: "unknown", why: "pmset failed" };
    await t.heart.tick();
    await t.heart.tick();
    expect(t.heart.batteryHold()).toBeNull();
    expect(t.logged.filter((l) => l.includes("cannot read the power source"))).toHaveLength(1);
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    await until(() => t.backend.cards.get("app/APP-1")?.status === "done");
  });
});

/** A turn gate that behaves like the runner's: closing is a no-op while closed, and a gate opens by itself at its expiry. */
function fakeGate() {
  const clock = { now: 0 };
  let gate: { until: number } | null = null;
  const current = () => {
    if (gate && clock.now >= gate.until) gate = null;
    return gate;
  };
  const holders = new TurnGateHolders({
    gate: current,
    park: (maxMs) => {
      if (maxMs === null) gate = null;
      else if (!current()) gate = { until: clock.now + maxMs };
    },
    now: () => clock.now,
  });
  return { holders, clock, closed: () => current() !== null };
}

describe("turn gate shared by the battery and a self-update (boros#1555)", () => {
  it("a drain alone closes and opens the gate as before", () => {
    const g = fakeGate();
    g.holders.update(1_000);
    expect(g.closed()).toBe(true);
    g.holders.update(null);
    expect(g.closed()).toBe(false);
    g.holders.update(1_000);
    g.clock.now = 1_000;
    expect(g.closed()).toBe(false);
  });

  it("a drain opening the gate (each tick, or after a failed update) keeps a battery hold closed", () => {
    const g = fakeGate();
    g.holders.holdForBattery();
    g.holders.update(null);
    expect(g.closed()).toBe(true);
    g.holders.update(500);
    g.clock.now = 10_000;
    g.holders.update(null);
    expect(g.closed()).toBe(true);
  });

  it("the battery replaces a drain's expiring gate, so its expiry never lets a turn through", () => {
    const g = fakeGate();
    g.holders.update(1_000);
    g.holders.holdForBattery();
    g.clock.now = 5_000;
    expect(g.closed()).toBe(true);
  });

  it("the battery's release hands the gate back to a drain still under way, for the rest of its time", () => {
    const g = fakeGate();
    g.holders.holdForBattery();
    g.clock.now = 100;
    g.holders.update(1_000);
    g.clock.now = 600;
    g.holders.releaseBattery();
    expect(g.closed()).toBe(true);
    g.clock.now = 1_100;
    expect(g.closed()).toBe(false);
  });

  it("the battery's release opens the gate when no drain wants it", () => {
    const g = fakeGate();
    g.holders.holdForBattery();
    g.holders.update(1_000);
    g.holders.update(null);
    g.holders.releaseBattery();
    expect(g.closed()).toBe(false);
  });

  it("a waiting self-update opening the gate in a heart's tick leaves a low battery's cards paused", async () => {
    const t = powered(done);
    t.power.now = battery(10);
    await t.heart.tick();
    expect(t.heart.runner.turnGate).not.toBeNull();
    // What heart.ts wires as the updater's parkTurns: a waiting update opens the gate, a failed one too.
    t.heart.parkTurnsForUpdate(null);
    await t.heart.tick();
    expect(t.heart.runner.turnGate).not.toBeNull();
    t.heart.parkTurnsForUpdate(60_000);
    t.power.now = AC;
    await t.heart.tick();
    // The drain keeps its gate after the battery hold ends.
    expect(t.heart.runner.turnGate).not.toBeNull();
    t.heart.parkTurnsForUpdate(null);
    expect(t.heart.runner.turnGate).toBeNull();
  });
});

function never(): never {
  throw new Error("missing fixture");
}
