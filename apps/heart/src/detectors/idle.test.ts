import type { Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { type IdleAlert, IdleLedger, type IdleMinutes, type IdleWithWork } from "../scheduler/waits";
import { IDLE_WITH_WORK, idleWithWorkDetector } from "./idle";
import type { TickInput } from "./input";

const tick = (minute: number): TickInput => ({
  now: new Date(Date.parse("2026-12-18T10:00:00Z") + minute * 60_000),
  events: [],
  projects: [] as Project[],
  cardsBy: new Map(),
  holding: false,
  online: true,
  load: { cpu: 0, memory: 0, rateLimitedRecently: false, mergeQueue: 0 },
});

function harness() {
  const kv = new Map<string, string>();
  const ledger = new IdleLedger({ get: (k) => kv.get(k) ?? null, set: (k, v) => kv.set(k, v) });
  let idle: IdleWithWork[] = [{ project: "app", causes: ["main red"] }];
  const alerts: IdleAlert[] = [];
  const minutes: Array<[string, IdleMinutes]> = [];
  const detector = idleWithWorkDetector({
    idle: () => idle,
    ledger,
    alertMinutes: () => 15,
    alert: (a) => alerts.push(a),
    minutes: (p, m) => minutes.push([p, m]),
  });
  return {
    detector,
    ledger,
    alerts,
    minutes,
    set: (next: IdleWithWork[]) => {
      idle = next;
    },
  };
}

describe("idle-with-work detector (boros#1424)", () => {
  it("sends one alert naming each hold and how long it held once idle for idleAlertMinutes, and never repeats it for the same stretch", () => {
    const h = harness();
    expect(h.detector.name).toBe(IDLE_WITH_WORK);
    expect(h.detector.detect(tick(0))).toEqual([]);
    h.detector.detect(tick(14));
    expect(h.alerts).toEqual([]);
    h.detector.detect(tick(15));
    expect(h.alerts).toEqual([
      {
        project: "app",
        since: tick(0).now.toISOString(),
        minutes: 15,
        holds: [{ cause: "main red", minutes: 15 }],
      },
    ]);
    h.detector.detect(tick(30));
    h.detector.detect(tick(45));
    expect(h.alerts).toHaveLength(1);
  });

  it("alerts again only for a new stretch, after the project was no longer idle", () => {
    const h = harness();
    h.detector.detect(tick(0));
    h.detector.detect(tick(15));
    h.set([]);
    h.detector.detect(tick(16));
    h.set([{ project: "app", causes: ["spec"] }]);
    h.detector.detect(tick(17));
    h.detector.detect(tick(32));
    expect(h.alerts.map((a) => a.holds)).toEqual([
      [{ cause: "main red", minutes: 15 }],
      [{ cause: "spec", minutes: 15 }],
    ]);
  });

  it("hands on the day's idle minutes by hold cause", () => {
    const h = harness();
    h.detector.detect(tick(0));
    h.detector.detect(tick(10));
    expect(h.minutes.at(-1)).toEqual(["app", { day: "2026-12-18", byCause: { "main red": 10 } }]);
  });
});
