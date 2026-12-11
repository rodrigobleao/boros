import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { newCard } from "../../test/heart-setup";
import { IDLE_ANOMALY_MS, type IdleActions, IdleAnomalyCheck, type IdleSample } from "./anomaly";

const card = (id: string) =>
  Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-10T00:00:00Z", status: "ready" });

function setup() {
  let now = Date.parse("2026-12-10T10:00:00Z");
  const check = new IdleAnomalyCheck(() => new Date(now));
  const sample: IdleSample = {
    project: "app",
    consuming: true,
    quotaAvailable: true,
    running: 0,
    ready: [card("APP-1"), card("APP-2")],
  };
  let started: Card | null = null;
  let holds: Record<string, string> = {};
  let starts = 0;
  const actions: IdleActions = {
    start: () => {
      starts++;
      return started;
    },
    why: (c) => holds[c.id] ?? null,
  };
  return {
    sample,
    starts: () => starts,
    canStart: (c: Card | null) => {
      started = c;
    },
    hold: (h: Record<string, string>) => {
      holds = h;
    },
    at: (ms: number, over: Partial<IdleSample> = {}) => {
      now += ms;
      return check.observe({ ...sample, ...over }, actions);
    },
  };
}

describe("the nothing-running anomaly check (FIX-189)", () => {
  it("starts a card after two minutes of Ready cards, quota available and nothing running", () => {
    const t = setup();
    t.canStart(card("APP-1"));
    expect(t.at(0)).toBeNull();
    expect(t.at(IDLE_ANOMALY_MS - 1)).toBeNull();
    expect(t.at(1)).toEqual({ project: "app", outcome: "started", card: "APP-1" });
  });

  it("files a bug when no card can start and nothing explains why", () => {
    const t = setup();
    t.hold({ "APP-2": "offline" });
    t.at(0);
    expect(t.at(IDLE_ANOMALY_MS)).toEqual({ project: "app", outcome: "bug", cards: ["APP-1"] });
  });

  it("files nothing when every Ready card waits for a stated reason", () => {
    const t = setup();
    t.hold({ "APP-1": "a self-update is due", "APP-2": "files overlap" });
    t.at(0);
    expect(t.at(IDLE_ANOMALY_MS)).toMatchObject({ outcome: "explained" });
  });

  it("acts once per two minutes while the anomaly lasts", () => {
    const t = setup();
    t.at(0);
    t.at(IDLE_ANOMALY_MS);
    expect(t.at(IDLE_ANOMALY_MS - 1)).toBeNull();
    expect(t.at(1)).toMatchObject({ outcome: "bug" });
    expect(t.starts()).toBe(2);
  });

  for (const [name, over] of [
    ["the project does not eat", { consuming: false }],
    ["the quota is used up", { quotaAvailable: false }],
    ["a card runs", { running: 1 }],
    ["no card is Ready", { ready: [] }],
  ] as const)
    it(`is no anomaly when ${name}`, () => {
      const t = setup();
      t.at(0, over);
      expect(t.at(IDLE_ANOMALY_MS, over)).toBeNull();
      expect(t.starts()).toBe(0);
    });

  it("starts its two minutes again when the anomaly ends in between", () => {
    const t = setup();
    t.at(0);
    t.at(IDLE_ANOMALY_MS - 1, { running: 1 });
    expect(t.at(1)).toBeNull();
    expect(t.at(IDLE_ANOMALY_MS)).toMatchObject({ outcome: "bug" });
  });
});
