import { HealthReport } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart, until } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Updater } from "../update/updater";
import { TickSteps, tickSteps } from "./tick-step";

afterEach(stopHeart);

const MINUTE = 60_000;

describe("the tick step in progress (FIX-240)", () => {
  it("the health report names the tick step under way and for how long", async () => {
    let now = Date.parse("2026-12-12T10:00:00Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, {
      now: () => new Date(now),
    });
    expect((await t.heart.health()).tick).toBeNull();

    // A tick that hangs on reading the quotas.
    let release = () => {};
    const hung = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = t.heart.readQuotas.bind(t.heart);
    t.heart.readQuotas = async (boot) => {
      await hung;
      return read(boot);
    };
    const tick = t.heart.tick();
    await until(() => tickSteps(t.heart).current()?.step === "read quotas");
    const startedAt = now;
    now += 90_000;

    const health = await t.heart.health();
    expect(HealthReport.parse(health).tick).toEqual({
      step: "read quotas",
      since: new Date(startedAt).toISOString(),
      seconds: 90,
    });

    release();
    await tick;
    expect((await t.heart.health()).tick).toBeNull();
  });

  it("remembers the step a tick failed on", () => {
    let now = 0;
    const steps = new TickSteps(() => now);
    const id = steps.begin("wait for recovery");
    steps.at(id, "watch main");
    now = 3 * MINUTE;
    steps.end(id, new Error("boom"));
    expect(steps.current()).toBeNull();
    now = 5 * MINUTE;
    expect(steps.describe()).toBe(
      'No tick is under way; the last one failed on step "watch main" 2 min ago.',
    );
  });

  it("the stuck-update alert names the tick step under way and for how long", () => {
    const clock = { now: 0 };
    const notes: Array<{ title: string; body: string }> = [];
    const repo = tempDir("tick-step");
    const u = new Updater({
      repoDir: repo,
      home: tempDir("tick-step-home"),
      busy: () => true,
      drainMs: () => 30 * MINUTE,
      now: () => clock.now,
      notify: (_event, title, body) => notes.push({ title, body }),
      kvGet: () => null,
      kvSet: () => {},
      restart: () => {},
      checkEveryMs: Number.POSITIVE_INFINITY,
    });
    const steps = new TickSteps(() => clock.now);
    u.watchTicks(() => steps.describe());
    u.merged(
      { slug: "boros", name: "boros", repos: [{ name: "boros", path: repo, github: "me/boros" }] },
      "FIX-9",
    );
    const id = steps.begin("wait for recovery");
    expect(u.holding()).toBe(true);
    clock.now = 2 * MINUTE;
    steps.at(id, "watch main");
    expect(u.holding()).toBe(true);

    clock.now = 30 * MINUTE;
    expect(u.holding()).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.title).toBe("boros's update is stuck");
    expect(notes[0]?.body).toContain('The tick is on step "watch main" for 28 min.');
    // Notification bodies are cut at 300 characters: the step must survive the cut.
    expect(notes[0]?.body.slice(0, 300)).toContain("for 28 min.");
  });
});
