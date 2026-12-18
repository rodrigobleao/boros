import { SETTINGS_SECTIONS } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  blockedSlo,
  boardSlo,
  computeSlos,
  decisionsSlo,
  readySlo,
  releaseSlo,
  type SloInputs,
  type SloThresholds,
  shortWindow,
  sloResult,
  uncoveredMs,
} from "./slo";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-13T12:00:00.000Z");

const T: SloThresholds = {
  windowDays: 7,
  shortWindowHours: 24,
  shortWindowMinOutcomes: 10,
  burnFeatureSlots: 1,
  decisions: { target: 1 },
  release: { target: 0.99, maxLagMinutes: 60 },
  board: { target: 0.99, maxStaleSeconds: 60 },
  ready: { target: 0.9, maxWaitMinutes: 2 },
  blocked: { target: 0.9, remedyMinutes: 15 },
};

describe("error budget", () => {
  it("leaves the whole budget when nothing is bad", () => {
    const r = sloResult("ready", 0.9, 10, 0, { from: NOW - DAY, to: NOW });
    expect(r).toMatchObject({ value: 1, budgetLeft: 1, burned: false });
  });

  it("spends the budget in proportion to the bad outcomes", () => {
    const r = sloResult("ready", 0.9, 20, 1, { from: NOW - DAY, to: NOW });
    expect(r.value).toBeCloseTo(0.95);
    expect(r.budgetLeft).toBeCloseTo(0.5);
    expect(r.burned).toBe(false);
  });

  it("burns when the bad outcomes exceed what the target allows", () => {
    const r = sloResult("ready", 0.9, 10, 2, { from: NOW - DAY, to: NOW });
    expect(r).toMatchObject({ budgetLeft: 0, burned: true });
  });

  it("reports the window it measured", () => {
    const r = sloResult("ready", 0.9, 0, 0, { from: NOW - 7 * DAY, to: NOW });
    expect(r.window).toEqual({ from: "2026-12-06T12:00:00.000Z", to: "2026-12-13T12:00:00.000Z" });
  });
});

describe("uncoveredMs", () => {
  it("subtracts overlapping excused intervals once", () => {
    expect(
      uncoveredMs(0, 10 * MIN, [
        { from: 2 * MIN, to: 5 * MIN },
        { from: 4 * MIN, to: 6 * MIN },
        { from: 9 * MIN, to: null },
      ]),
    ).toBe(5 * MIN);
  });
});

describe("decisions SLO", () => {
  it("burns on one lost decision in the window", () => {
    const r = decisionsSlo(
      [
        { project: "p", card: "p#1", askedAt: NOW - 2 * DAY, endedAt: NOW - DAY, answered: true },
        { project: "p", card: "p#2", askedAt: NOW - 2 * DAY, endedAt: NOW - HOUR, answered: false },
      ],
      T,
      NOW,
    );
    expect(r).toMatchObject({ id: "decisions", total: 2, bad: 1, burned: true, budgetLeft: 0 });
  });

  it("ignores a decision lost before the window and one still waiting", () => {
    const r = decisionsSlo(
      [
        { project: "p", card: "p#1", askedAt: NOW - 10 * DAY, endedAt: NOW - 8 * DAY, answered: false },
        { project: "p", card: "p#2", askedAt: NOW - HOUR, endedAt: null, answered: false },
      ],
      T,
      NOW,
    );
    expect(r).toMatchObject({ total: 0, bad: 0, burned: false, value: 1 });
  });
});

describe("release SLO", () => {
  const starts = [{ version: "v0.4.1", at: NOW - 8 * DAY }];

  it("is met when the heart runs the newest release", () => {
    const r = releaseSlo({ releases: [{ version: "v0.4.1", at: NOW - 9 * DAY }], starts, busy: [] }, T, NOW);
    expect(r).toMatchObject({ id: "release", bad: 0, burned: false });
    expect(r.total).toBe(7 * 24 * 60 + 1);
  });

  it("counts the idle minutes past the hour of lag behind a newer release", () => {
    const r = releaseSlo(
      {
        releases: [{ version: "v0.4.2", at: NOW - 3 * HOUR }],
        starts: [...starts, { version: "0.4.2", at: NOW - HOUR }],
        busy: [],
      },
      T,
      NOW,
    );
    // Behind from 3 h ago; the lag counts from 2 h ago until the update an hour ago.
    expect(r.bad).toBe(60);
    expect(r.burned).toBe(false);
  });

  it("excuses the lag while a card runs", () => {
    const r = releaseSlo(
      {
        releases: [{ version: "v0.4.2", at: NOW - 3 * DAY }],
        starts,
        busy: [{ from: NOW - 3 * DAY, to: null }],
      },
      T,
      NOW,
    );
    expect(r).toMatchObject({ bad: 0, burned: false });
  });

  it("burns when the heart stays a day behind while idle", () => {
    const r = releaseSlo({ releases: [{ version: "v0.4.2", at: NOW - 2 * DAY }], starts, busy: [] }, T, NOW);
    expect(r.burned).toBe(true);
  });
});

describe("board SLO", () => {
  it("counts a sample older than the threshold as bad", () => {
    const r = boardSlo(
      {
        samples: [
          { project: "a", at: NOW, listedAt: NOW - 30_000 },
          { project: "b", at: NOW, listedAt: NOW - 5 * MIN },
        ],
        offline: [],
      },
      T,
      NOW,
    );
    expect(r).toMatchObject({ id: "board", total: 2, bad: 1, burned: true });
  });

  it("skips samples taken while GitHub was unreachable", () => {
    const r = boardSlo(
      { samples: [{ project: "a", at: NOW, listedAt: null }], offline: [{ from: NOW - HOUR, to: null }] },
      T,
      NOW,
    );
    expect(r).toMatchObject({ total: 0, burned: false });
  });
});

describe("ready SLO", () => {
  it("counts a Ready card started within two minutes as good", () => {
    const r = readySlo(
      { waits: [{ project: "p", card: "p#1", readyAt: NOW - HOUR, endedAt: NOW - HOUR + MIN }], excused: [] },
      T,
      NOW,
    );
    expect(r).toMatchObject({ id: "ready", total: 1, bad: 0, burned: false });
  });

  it("burns when Ready cards wait with quota while boros eats", () => {
    const r = readySlo(
      {
        waits: [
          { project: "p", card: "p#1", readyAt: NOW - HOUR, endedAt: NOW - HOUR + 10 * MIN },
          { project: "p", card: "p#2", readyAt: NOW - 30 * MIN, endedAt: null },
        ],
        excused: [],
      },
      T,
      NOW,
    );
    expect(r).toMatchObject({ total: 2, bad: 2, burned: true });
  });

  it("excuses the time without quota or with self-consumption off", () => {
    const r = readySlo(
      {
        waits: [{ project: "p", card: "p#1", readyAt: NOW - HOUR, endedAt: NOW - HOUR + 10 * MIN }],
        excused: [{ from: NOW - HOUR, to: NOW - HOUR + 9 * MIN }],
      },
      T,
      NOW,
    );
    expect(r).toMatchObject({ total: 1, bad: 0 });
  });

  it("does not count an open wait that is still under the threshold", () => {
    const r = readySlo(
      { waits: [{ project: "p", card: "p#1", readyAt: NOW - MIN, endedAt: null }], excused: [] },
      T,
      NOW,
    );
    expect(r.total).toBe(0);
  });
});

describe("blocked SLO", () => {
  it("counts a remedy within fifteen minutes as good and a later one as bad", () => {
    const r = blockedSlo(
      [
        { project: "p", card: "p#1", blockedAt: NOW - DAY, remediedAt: NOW - DAY + 5 * MIN },
        { project: "p", card: "p#2", blockedAt: NOW - DAY, remediedAt: NOW - DAY + HOUR },
      ],
      T,
      NOW,
    );
    expect(r).toMatchObject({ id: "blocked", total: 2, bad: 1, burned: true });
  });

  it("counts a blocked card without a remedy once it is late", () => {
    const r = blockedSlo(
      [
        { project: "p", card: "p#1", blockedAt: NOW - HOUR, remediedAt: null },
        { project: "p", card: "p#2", blockedAt: NOW - 5 * MIN, remediedAt: null },
      ],
      T,
      NOW,
    );
    expect(r).toMatchObject({ total: 1, bad: 1 });
  });
});

describe("computeSlos", () => {
  it("reports the five SLOs and whether any is burned", () => {
    const inputs: SloInputs = {
      now: NOW,
      decisions: [],
      release: { releases: [], starts: [], busy: [] },
      board: { samples: [], offline: [] },
      ready: { waits: [], excused: [] },
      blocked: [{ project: "p", card: "p#1", blockedAt: NOW - DAY, remediedAt: NOW - DAY + HOUR }],
    };
    const report = computeSlos(inputs, T);
    expect(report.slos.map((s) => s.id)).toEqual(["decisions", "release", "board", "ready", "blocked"]);
    expect(report.burned).toBe(true);
    expect(report.at).toBe("2026-12-13T12:00:00.000Z");
  });
});

describe("short window (boros#1375)", () => {
  it("defaults to a 24 h window judged against the target from 10 outcomes, with the targets unchanged", () => {
    const slo = SETTINGS_SECTIONS.slo.parse(undefined);
    expect(slo).toMatchObject({ windowDays: 7, shortWindowHours: 24, shortWindowMinOutcomes: 10 });
    expect([
      slo.decisions.target,
      slo.release.target,
      slo.board.target,
      slo.ready.target,
      slo.blocked.target,
    ]).toEqual([1, 0.99, 0.99, 0.95, 0.95]);
  });

  const good = (n: number, at: number) => Array.from({ length: n }, () => ({ at, bad: false }));

  it("counts a short window with fewer outcomes than the minimum and no bad one as not burning", () => {
    const r = shortWindow(0.9, good(3, NOW - HOUR), T, NOW);
    expect(r).toMatchObject({ hours: 24, total: 3, bad: 0, burning: false, since: null });
  });

  it("counts a short window with fewer outcomes than the minimum and one bad outcome as burning", () => {
    const r = shortWindow(0.5, [...good(3, NOW - HOUR), { at: NOW - 2 * HOUR, bad: true }], T, NOW);
    expect(r).toMatchObject({
      total: 4,
      bad: 1,
      burning: true,
      since: new Date(NOW - 2 * HOUR).toISOString(),
    });
  });

  it("judges a short window with enough outcomes against the target", () => {
    const one = shortWindow(0.9, [...good(19, NOW - HOUR), { at: NOW - HOUR, bad: true }], T, NOW);
    expect(one.burning).toBe(false);
    const three = shortWindow(
      0.9,
      [...good(17, NOW - HOUR), ...Array.from({ length: 3 }, () => ({ at: NOW - HOUR, bad: true }))],
      T,
      NOW,
    );
    expect(three.burning).toBe(true);
  });

  it("leaves out outcomes older than shortWindowHours", () => {
    const r = shortWindow(0.9, [{ at: NOW - 2 * DAY, bad: true }, ...good(2, NOW - HOUR)], T, NOW);
    expect(r).toMatchObject({ total: 2, bad: 0, burning: false });
  });

  it("measures each SLO over the short window too: a late blocked card long ago is burned but recovering", () => {
    const r = blockedSlo(
      [
        { project: "p", card: "p#1", blockedAt: NOW - 3 * DAY, remediedAt: NOW - 3 * DAY + HOUR },
        { project: "p", card: "p#2", blockedAt: NOW - 2 * HOUR, remediedAt: NOW - 2 * HOUR + MIN },
      ],
      T,
      NOW,
    );
    expect(r.burned).toBe(true);
    expect(r.short).toMatchObject({ total: 1, bad: 0, burning: false });
  });

  it("counts a still-open late wait in the short window from when it became late", () => {
    const r = blockedSlo([{ project: "p", card: "p#1", blockedAt: NOW - HOUR, remediedAt: null }], T, NOW);
    expect(r.short).toMatchObject({ total: 1, bad: 1, burning: true });
    expect(r.short?.since).toBe(new Date(NOW - HOUR + 15 * MIN).toISOString());
    const old = blockedSlo(
      [{ project: "p", card: "p#1", blockedAt: NOW - 3 * DAY, remediedAt: null }],
      T,
      NOW,
    );
    expect(old.short?.since).toBe(new Date(NOW - DAY).toISOString());
  });
});
