import {
  type CardStatus,
  type Detector,
  type DetectorInput,
  type NewEvent,
  SettingsSchema,
} from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import { burstDetector } from "./bursts";
import { flappingDetector } from "./flapping";
import { lookbackMinutes } from "./index";
import { DetectorRegistry } from "./registry";
import { sharedCauseDetector } from "./shared-causes";
import { throughputDetector } from "./throughput";
import { EventWindow } from "./window";

const MINUTE = 60_000;
/** The defaults a settings file without a `detectors` section gets. */
const limits = SettingsSchema.shape.detectors.parse(undefined);

/** Events recorded through the real event log, read back through the detectors' window. */
function recorder() {
  const db = new Db(":memory:");
  let now = Date.parse("2026-12-10T10:00:00Z");
  const log = new EventLog(db, { now: () => new Date(now) });
  const window = new EventWindow(db, log);
  const subject = { actor: "heart" as const };
  return {
    later: (minutes: number) => {
      now += minutes * MINUTE;
    },
    status: (project: string, card: string, to: CardStatus, from: CardStatus | null = null) =>
      log.append({ ...subject, project, card, kind: "card.status_changed", data: { from, to } }),
    system: (event: Omit<NewEvent, "actor" | "project" | "card">) =>
      log.append({ ...subject, project: "", card: null, ...event } as NewEvent),
    input: (): DetectorInput => {
      const at = new Date(now);
      return { now: at, events: window.read(at, lookbackMinutes(limits)) };
    },
  };
}

function detect(detector: Detector, input: DetectorInput) {
  return detector
    .detect(input)
    .map((s) => ({ key: s.key, severity: s.severity, evidence: s.evidence.events }));
}

describe("event window", () => {
  it("keeps only the events of the lookback, reading each appended event once", () => {
    const t = recorder();
    t.status("app", "APP-1", "in_progress");
    t.later(lookbackMinutes(limits) + 1);
    const recent = t.status("app", "APP-2", "in_progress");
    expect(t.input().events.map((e) => e.seq)).toEqual([recent.seq]);
    expect(t.input().events.map((e) => e.seq)).toEqual([recent.seq]);
  });
});

describe("throughput detector", () => {
  const detector = throughputDetector(() => limits.throughput);
  const half = limits.throughput.windowMinutes / 2;

  it("fires when cards started long ago and none merged", () => {
    const t = recorder();
    for (let i = 1; i <= limits.throughput.minStarts; i++) t.status("app", `APP-${i}`, "in_progress");
    t.later(half + 1);
    const [signal] = detect(detector, t.input());
    expect(signal).toMatchObject({ key: "app", severity: "warning" });
    expect(signal?.evidence).toHaveLength(limits.throughput.minStarts);
  });

  it("stays quiet when the cards merged, recorded as the heart records a merge", () => {
    const t = recorder();
    for (let i = 1; i <= limits.throughput.minStarts; i++)
      t.status("app", `APP-${i}`, "in_progress", "ready");
    t.later(half);
    for (let i = 1; i <= limits.throughput.minStarts; i++) {
      t.status("app", `APP-${i}`, "review", "in_progress");
      t.status("app", `APP-${i}`, "merging", "review");
      t.status("app", `APP-${i}`, "done", "merging");
    }
    t.later(1);
    expect(detect(detector, t.input())).toEqual([]);
  });

  it("stays quiet while the cards started only recently", () => {
    const t = recorder();
    for (let i = 1; i <= limits.throughput.minStarts; i++) t.status("app", `APP-${i}`, "in_progress");
    t.later(half - 1);
    expect(detect(detector, t.input())).toEqual([]);
  });

  it("is quiet again once a card merges", () => {
    const t = recorder();
    for (let i = 1; i <= limits.throughput.minStarts; i++) t.status("app", `APP-${i}`, "in_progress");
    t.later(half + 1);
    const [signal] = detector.detect(t.input());
    t.later(1);
    expect(signal?.quiet(t.input())).toBe(false);
    t.status("app", "APP-1", "done", "merging");
    expect(signal?.quiet(t.input())).toBe(true);
  });
});

describe("burst detector", () => {
  const detector = burstDetector(() => limits.bursts);

  it("fires when several cards of a project are blocked within the window", () => {
    const t = recorder();
    for (let i = 1; i <= limits.bursts.blockedCards; i++) {
      t.status("app", `APP-${i}`, "blocked", "in_progress");
      t.later(1);
    }
    expect(detect(detector, t.input())).toMatchObject([{ key: "app", severity: "warning" }]);
  });

  it("stays quiet when the blocks are spread wider than the window, or across projects", () => {
    const t = recorder();
    for (let i = 1; i <= limits.bursts.blockedCards; i++) {
      t.status(`p${i}`, `APP-${i}`, "blocked");
      t.status("app", `APP-${i}`, "blocked");
      t.later(limits.bursts.windowMinutes / 2 + 1);
    }
    expect(detect(detector, t.input())).toEqual([]);
  });

  it("is quiet again after a whole window without a block in the project", () => {
    const t = recorder();
    for (let i = 1; i <= limits.bursts.blockedCards; i++) t.status("app", `APP-${i}`, "blocked");
    const [signal] = detector.detect(t.input());
    t.later(limits.bursts.windowMinutes - 1);
    expect(signal?.quiet(t.input())).toBe(false);
    t.later(2);
    expect(signal?.quiet(t.input())).toBe(true);
  });
});

describe("shared-cause detector", () => {
  const detector = sharedCauseDetector(() => limits.sharedCauses);

  it("fires when cards of several projects are blocked right after one release", () => {
    const t = recorder();
    const release = t.system({ kind: "heart.started", data: { version: "0.4.25" } });
    for (let i = 1; i <= limits.sharedCauses.cards; i++) {
      t.later(2);
      t.status(`p${i}`, `APP-${i}`, "blocked");
    }
    const [signal] = detect(detector, t.input());
    expect(signal).toMatchObject({ key: "release 0.4.25", severity: "critical" });
    expect(signal?.evidence[0]).toBe(release.seq);
  });

  it("counts each block for the latest cause before it", () => {
    const t = recorder();
    t.system({ kind: "heart.started", data: { version: "0.4.25" } });
    t.status("p1", "APP-1", "blocked");
    t.system({ kind: "connectivity.changed", data: { state: "offline" } });
    for (let i = 2; i <= limits.sharedCauses.cards + 1; i++) t.status(`p${i}`, `APP-${i}`, "blocked");
    expect(detect(detector, t.input()).map((s) => s.key)).toEqual(["connectivity offline"]);
  });

  it("stays quiet on healthy input: few blocks, or blocks long after the event", () => {
    const t = recorder();
    t.system({ kind: "heart.started", data: { version: "0.4.25" } });
    t.system({ kind: "connectivity.changed", data: { state: "online" } });
    t.status("p1", "APP-1", "blocked");
    t.later(limits.sharedCauses.windowMinutes + 1);
    for (let i = 2; i <= limits.sharedCauses.cards + 1; i++) t.status(`p${i}`, `APP-${i}`, "blocked");
    expect(detect(detector, t.input())).toEqual([]);
  });
});

describe("flapping detector", () => {
  const detector = flappingDetector(() => limits.flapping);

  it("fires when a card keeps entering the same status", () => {
    const t = recorder();
    for (let i = 0; i < limits.flapping.repeats; i++) {
      t.status("app", "APP-1", "in_progress", "ready");
      t.later(1);
      t.status("app", "APP-1", "ready", "in_progress");
      t.later(1);
    }
    expect(detect(detector, t.input())).toMatchObject([{ key: "app/APP-1", severity: "warning" }]);
  });

  it("fires when the connection keeps changing", () => {
    const t = recorder();
    for (let i = 0; i < limits.flapping.connectivityChanges; i++)
      t.system({ kind: "connectivity.changed", data: { state: i % 2 ? "online" : "offline" } });
    expect(detect(detector, t.input()).map((s) => s.key)).toEqual(["connectivity"]);
  });

  it("stays quiet on a card's normal path and a single outage", () => {
    const t = recorder();
    for (const to of ["ready", "in_progress", "review", "merging", "done"] as const) {
      t.status("app", "APP-1", to);
      t.later(5);
    }
    t.system({ kind: "connectivity.changed", data: { state: "offline" } });
    t.system({ kind: "connectivity.changed", data: { state: "online" } });
    expect(detect(detector, t.input())).toEqual([]);
  });

  it("is quiet again once the card settles", () => {
    const t = recorder();
    for (let i = 0; i < limits.flapping.repeats; i++) {
      t.status("app", "APP-1", "in_progress");
      t.status("app", "APP-1", "ready");
    }
    const [signal] = detector.detect(t.input());
    expect(signal?.quiet(t.input())).toBe(false);
    t.status("app", "APP-1", "done");
    expect(signal?.quiet(t.input())).toBe(true);
  });
});

describe("the event detectors in the registry", () => {
  it("raise one signal for a burst seen on two ticks", () => {
    const t = recorder();
    const r = new DetectorRegistry(() => {}).register(burstDetector(() => limits.bursts));
    for (let i = 1; i <= limits.bursts.blockedCards; i++) t.status("app", `APP-${i}`, "blocked");
    expect(r.run(t.input()).raised).toHaveLength(1);
    t.later(1);
    t.status("app", "APP-9", "blocked");
    expect(r.run(t.input()).raised).toEqual([]);
    expect(r.open()).toHaveLength(1);
  });
});
