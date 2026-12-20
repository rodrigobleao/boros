import { describe, expect, it } from "vitest";
import {
  BATTERY_LOW_TITLE,
  fromPmset,
  ON_BATTERY_TITLE,
  type PowerReading,
  PowerWatch,
  READ_EVERY_MS,
  readPower,
  systemPower,
} from "./power";

/** A battery watch over a fake power port: set `power` and call check(), as the tick does. */
function watch(start: PowerReading, opts: { running?: number; min?: number } = {}) {
  const state = { power: start, running: opts.running ?? 2, min: opts.min ?? 20 };
  const notes: string[] = [];
  const warnings: string[] = [];
  const calls: string[] = [];
  const w = new PowerWatch({
    read: () => state.power,
    minPercent: () => state.min,
    running: () => state.running,
    notify: (title, body) => notes.push(`${title}: ${body}`),
    warn: (line) => warnings.push(line),
    park: () => calls.push("park"),
    checkpoint: () => calls.push("checkpoint"),
    release: () => calls.push("release"),
  });
  return { w, state, notes, warnings, calls };
}

const battery = (percent: number | null): PowerReading => ({ source: "battery", percent });
const AC: PowerReading = { source: "ac" };

describe("fromPmset", () => {
  it("reads AC power", () => {
    expect(fromPmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged;")).toEqual({
      source: "ac",
    });
  });

  it("reads the battery and its charge", () => {
    expect(
      fromPmset(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t17%; discharging; 0:40 remaining",
      ),
    ).toEqual({ source: "battery", percent: 17 });
  });

  it("is unknown when pmset says something else", () => {
    expect(fromPmset("garbage").source).toBe("unknown");
    expect(fromPmset("Now drawing from 'UPS Power'").source).toBe("unknown");
  });
});

describe("readPower", () => {
  it("is unknown on a platform it cannot read", () => {
    expect(readPower(() => "", "linux").source).toBe("unknown");
  });

  it("is unknown when pmset fails, never throwing", () => {
    const r = readPower(() => {
      throw new Error("no pmset");
    }, "darwin");
    expect(r).toEqual({ source: "unknown", why: "pmset failed: no pmset" });
  });
});

describe("systemPower", () => {
  it("reads the power source at most once per READ_EVERY_MS", () => {
    let clock = 0;
    let reads = 0;
    const power = systemPower(
      () => {
        reads++;
        return { source: "ac" };
      },
      () => clock,
    );
    power();
    clock = READ_EVERY_MS - 1;
    power();
    expect(reads).toBe(1);
    clock = READ_EVERY_MS;
    power();
    expect(reads).toBe(2);
  });
});

describe("PowerWatch", () => {
  it("warns once per battery period while cards run", () => {
    const t = watch(AC);
    t.w.check();
    t.state.power = battery(80);
    t.w.check();
    t.w.check();
    t.state.power = battery(70);
    t.w.check();
    expect(t.notes.filter((n) => n.startsWith(ON_BATTERY_TITLE))).toHaveLength(1);
    // AC power ends the period: the next switch to the battery warns again.
    t.state.power = AC;
    t.w.check();
    t.state.power = battery(60);
    t.w.check();
    expect(t.notes.filter((n) => n.startsWith(ON_BATTERY_TITLE))).toHaveLength(2);
    expect(t.w.hold()).toBeNull();
  });

  it("holds under batteryMinPercent: checkpoints and pauses running cards, naming the battery level", () => {
    const t = watch(battery(15));
    t.w.check();
    expect(t.w.hold()).toContain("battery at 15%");
    expect(t.w.hold()).toContain("scheduler.batteryMinPercent 20%");
    expect(t.calls).toEqual(["park", "checkpoint"]);
    expect(t.notes.some((n) => n.startsWith(BATTERY_LOW_TITLE))).toBe(true);
    // Later checks keep the cards parked, without a second checkpoint or notification.
    t.state.power = battery(14);
    t.w.check();
    expect(t.calls).toEqual(["park", "checkpoint", "park"]);
    expect(t.w.hold()).toContain("battery at 14%");
    expect(t.notes.filter((n) => n.startsWith(BATTERY_LOW_TITLE))).toHaveLength(1);
  });

  it("says how many running cards the low battery paused", () => {
    const two = watch(battery(15));
    two.w.check();
    expect(two.notes.find((n) => n.startsWith(BATTERY_LOW_TITLE))).toContain(
      "2 running cards checkpointed and paused, no new card starts.",
    );
    const one = watch(battery(15), { running: 1 });
    one.w.check();
    expect(one.notes.find((n) => n.startsWith(BATTERY_LOW_TITLE))).toContain(
      "1 running card checkpointed and paused, no new card starts.",
    );
  });

  it("says no card is running, never '0 running cards checkpointed', when the battery runs low with none", () => {
    const t = watch(battery(15), { running: 0 });
    t.w.check();
    const note = t.notes.find((n) => n.startsWith(BATTERY_LOW_TITLE)) ?? "";
    expect(note).toContain("Battery at 15% (under 20%): no card is running and no new card starts.");
    expect(note).not.toContain("checkpointed");
    expect(t.w.hold()).toContain("battery at 15%");
  });

  it("releases the hold when AC power returns", () => {
    const t = watch(battery(10));
    t.w.check();
    t.state.power = AC;
    t.w.check();
    expect(t.w.hold()).toBeNull();
    expect(t.calls.at(-1)).toBe("release");
  });

  it("releases the hold once the charge rises above the threshold, not at it", () => {
    const t = watch(battery(19));
    t.w.check();
    t.state.power = battery(20);
    t.w.check();
    expect(t.w.hold()).not.toBeNull();
    t.state.power = battery(21);
    t.w.check();
    expect(t.w.hold()).toBeNull();
    expect(t.calls.at(-1)).toBe("release");
  });

  it("never holds with batteryMinPercent 0 or an unknown charge", () => {
    const off = watch(battery(3), { min: 0 });
    off.w.check();
    expect(off.w.hold()).toBeNull();
    const unknown = watch(battery(null));
    unknown.w.check();
    expect(unknown.w.hold()).toBeNull();
  });

  it("holds nothing and warns once when the power source cannot be read", () => {
    const t = watch(battery(10));
    t.w.check();
    t.state.power = { source: "unknown", why: "pmset failed" };
    t.w.check();
    t.w.check();
    expect(t.w.hold()).toBeNull();
    expect(t.calls.at(-1)).toBe("release");
    expect(t.warnings).toHaveLength(1);
    expect(t.warnings[0]).toContain("pmset failed");
  });

  it("treats a power port that throws as unreadable", () => {
    const t = watch(AC);
    const w = new PowerWatch({
      read: () => {
        throw new Error("port broke");
      },
      minPercent: () => 20,
      running: () => 0,
      notify: () => {},
      warn: (line) => t.warnings.push(line),
      park: () => {},
      checkpoint: () => {},
      release: () => {},
    });
    w.check();
    w.check();
    expect(w.hold()).toBeNull();
    expect(t.warnings).toHaveLength(1);
  });
});
