import type { Detector, DetectorInput, LoggedEvent, Signal } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { DetectorRegistry } from "../detectors";
import { EventLog } from "../events/log";
import { Incidents } from "./incidents";

const T0 = Date.parse("2026-12-10T10:00:00Z");

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

/** A detector that fires while `firing` is set, with a quiet check the test controls. */
function fake(name = "bursts") {
  const state = { firing: true, quiet: false, severity: "warning" as Signal["severity"], seq: 7 };
  const detector: Detector = {
    name,
    detect: () =>
      state.firing
        ? [
            {
              detector: name,
              key: "app",
              project: "app",
              card: null,
              severity: state.severity,
              summary: "3 cards of app blocked in 30 minutes",
              evidence: { events: [state.seq], facts: { blocked: 3 } },
              quiet: () => state.quiet,
            },
          ]
        : [],
  };
  return { state, detector };
}

/** The real registry and event log, an in-memory database and a clock the test moves. */
function setup(quietMinutes = 30) {
  const db = new Db(":memory:");
  opened.push(db);
  const clock = { minute: 0 };
  const now = () => new Date(T0 + clock.minute * 60_000);
  const events = new EventLog(db, { now });
  const build = () => ({
    registry: new DetectorRegistry<DetectorInput>((e) => {
      throw e;
    }),
    incidents: new Incidents({ db, events, now, quietMinutes: () => quietMinutes }),
  });
  const logged = (): LoggedEvent[] =>
    events
      .after(0, 500)
      .map((e) => e.event)
      .filter((e): e is LoggedEvent => e !== null && e.kind === "incident.changed");
  const t = {
    db,
    ...build(),
    logged,
    /** One tick at `minute`: the registry runs, then incidents follow its pass. */
    tick: (minute: number) => {
      clock.minute = minute;
      const pass = t.registry.run({ now: now(), events: [] });
      return t.incidents.follow(pass, t.registry.open());
    },
    /** A heart restart: a new registry, empty, with `detector`, and new incidents over the same database. */
    restart: (detector: Detector) => {
      Object.assign(t, build());
      t.registry.register(detector);
    },
  };
  return t;
}

describe("incidents", () => {
  it("opens one incident from a signal with its dedup key, evidence and severity", () => {
    const t = setup();
    const f = fake();
    f.state.severity = "critical";
    t.registry.register(f.detector);
    t.tick(0);
    expect(t.incidents.open()).toEqual([
      expect.objectContaining({
        detector: "bursts",
        key: "app",
        project: "app",
        severity: "critical",
        evidence: { events: [7], facts: { blocked: 3 } },
        state: "open",
        count: 1,
      }),
    ]);
  });

  it("keeps one open problem as one incident and raises its count on a later occurrence", () => {
    const t = setup();
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    t.tick(1);
    t.tick(2);
    // The condition goes away and its quiet check holds, then it comes back before the quiet time is over.
    f.state.firing = false;
    f.state.quiet = true;
    t.tick(3);
    f.state.firing = true;
    f.state.seq = 9;
    t.tick(10);
    const all = t.incidents.open();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ count: 2, state: "open", evidence: { events: [9] }, quietSince: null });
    expect(t.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM incidents")?.n).toBe(1);
  });

  it("raises the severity of an incident whose signal stays open without raising its count", () => {
    const t = setup();
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    f.state.severity = "critical";
    t.tick(1);
    const all = t.incidents.open();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ severity: "critical", count: 1, state: "open" });
  });

  it("refuses a second open incident for the same detector and key in the database", () => {
    const t = setup();
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    expect(() =>
      t.db.run(
        `INSERT INTO incidents(detector, dedup_key, project, severity, summary, evidence, state, opened_at, last_seen_at)
           VALUES ('bursts', 'app', 'app', 'warning', 'x', '{}', 'open', 'now', 'now')`,
      ),
    ).toThrow();
  });

  it("resolves an incident only after its detector stayed quiet for the configured time", () => {
    const t = setup(30);
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    f.state.firing = false;
    // Not detected but the quiet check does not hold yet: the signal stays open, so does the incident.
    t.tick(5);
    expect(t.incidents.open()[0]?.quietSince).toBeNull();
    f.state.quiet = true;
    t.tick(10);
    expect(t.incidents.open()[0]?.quietSince).toBe(new Date(T0 + 10 * 60_000).toISOString());
    t.tick(39);
    expect(t.incidents.open()).toHaveLength(1);
    const changes = t.tick(40);
    expect(changes.map((c) => c.to)).toEqual(["resolved"]);
    expect(t.incidents.open()).toEqual([]);
    expect(t.incidents.get(changes[0]?.incident.id ?? 0)?.resolvedAt).toBe(
      new Date(T0 + 40 * 60_000).toISOString(),
    );
  });

  it("restarts the quiet time when the problem comes back", () => {
    const t = setup(30);
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    f.state.firing = false;
    f.state.quiet = true;
    t.tick(1);
    f.state.firing = true;
    t.tick(20);
    f.state.firing = false;
    t.tick(25);
    t.tick(40);
    expect(t.incidents.open()).toHaveLength(1);
    t.tick(55);
    expect(t.incidents.open()).toEqual([]);
  });

  it("opens a new incident when the problem comes back after it was resolved", () => {
    const t = setup(0);
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    f.state.firing = false;
    f.state.quiet = true;
    t.tick(1);
    t.tick(2);
    expect(t.incidents.open()).toEqual([]);
    f.state.firing = true;
    t.tick(3);
    expect(t.incidents.open()).toEqual([expect.objectContaining({ count: 1, state: "open" })]);
    expect(t.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM incidents")?.n).toBe(2);
  });

  it("records every state change as an incident.changed event", () => {
    const t = setup(0);
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    const id = t.incidents.open()[0]?.id ?? 0;
    t.incidents.mark(id, "mitigating");
    t.incidents.mark(id, "mitigated");
    f.state.firing = false;
    f.state.quiet = true;
    t.tick(1);
    t.tick(2);
    expect(t.logged().map((e) => e.data)).toEqual([
      { incident: id, detector: "bursts", from: null, to: "open", severity: "warning", count: 1 },
      { incident: id, detector: "bursts", from: "open", to: "mitigating", severity: "warning", count: 1 },
      {
        incident: id,
        detector: "bursts",
        from: "mitigating",
        to: "mitigated",
        severity: "warning",
        count: 1,
      },
      { incident: id, detector: "bursts", from: "mitigated", to: "resolved", severity: "warning", count: 1 },
    ]);
    expect(t.logged().every((e) => e.project === "app" && e.actor === "heart")).toBe(true);
  });

  it("reopens a mitigated incident when the problem occurs again, recording the change", () => {
    const t = setup();
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    const id = t.incidents.open()[0]?.id ?? 0;
    t.incidents.mark(id, "mitigated");
    f.state.firing = false;
    f.state.quiet = true;
    t.tick(1);
    f.state.firing = true;
    t.tick(2);
    expect(t.incidents.get(id)).toMatchObject({ state: "open", count: 2 });
    expect(t.logged().at(-1)?.data).toMatchObject({ from: "mitigated", to: "open", count: 2 });
  });

  it("refuses to mitigate a resolved incident", () => {
    const t = setup(0);
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    const id = t.incidents.open()[0]?.id ?? 0;
    f.state.firing = false;
    f.state.quiet = true;
    t.tick(1);
    t.tick(2);
    expect(() => t.incidents.mark(id, "mitigating")).toThrow(/resolved/);
  });

  it("does not count a problem that never went away as a new occurrence after a restart", () => {
    const t = setup();
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    t.restart(f.detector);
    t.tick(5);
    t.tick(6);
    expect(t.incidents.open()).toEqual([
      expect.objectContaining({ count: 1, state: "open", quietSince: null }),
    ]);
  });

  it("never takes an incident whose signal the restarted registry does not hold as quiet", () => {
    const t = setup(30);
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    // The heart restarts; the detector no longer detects the problem but its quiet check was never asked.
    f.state.firing = false;
    t.restart(f.detector);
    t.tick(5);
    t.tick(60);
    expect(t.incidents.open()).toEqual([
      expect.objectContaining({ count: 1, state: "open", quietSince: null }),
    ]);
    // The detector raises it again, then its quiet check holds: only then does the quiet time start.
    f.state.firing = true;
    t.tick(61);
    f.state.firing = false;
    f.state.quiet = true;
    t.tick(62);
    t.tick(91);
    expect(t.incidents.open()).toHaveLength(1);
    t.tick(92);
    expect(t.incidents.open()).toEqual([]);
  });

  it("keeps the quiet time an incident started before a restart", () => {
    const t = setup(30);
    const f = fake();
    t.registry.register(f.detector);
    t.tick(0);
    f.state.firing = false;
    f.state.quiet = true;
    t.tick(1);
    t.restart(f.detector);
    t.tick(30);
    expect(t.incidents.open()).toHaveLength(1);
    t.tick(31);
    expect(t.incidents.open()).toEqual([]);
  });
});
