import type { Detector, DetectorInput, Incident, LoggedEvent } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { DetectorRegistry } from "../detectors";
import { EventLog } from "../events/log";
import { Incidents } from "../incidents/incidents";
import type { CloseInput } from "./shadow";
import { OPERATOR_VERIFY_SINCE, OperatorVerifier, verifyDecision } from "./verify";

const T0 = Date.parse("2026-12-10T10:00:00Z");

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

/** A detector that fires while `firing` is set, with a quiet check the test controls. */
function fake() {
  const state = { firing: true, quiet: false };
  const detector: Detector = {
    name: "bursts",
    detect: () =>
      state.firing
        ? [
            {
              detector: "bursts",
              key: "app",
              project: "app",
              card: null,
              severity: "warning",
              summary: "3 cards of app blocked in 30 minutes",
              evidence: { events: [], facts: { blocked: 3 } },
              quiet: () => state.quiet,
            },
          ]
        : [],
  };
  return { state, detector };
}

/**
 * The real registry, incidents and event log over an in-memory database, a clock the test moves, and the verifier fed
 * every `incident.changed` event the log holds, as the heart's consumer is.
 */
function setup(quietMinutes = 30) {
  const db = new Db(":memory:");
  opened.push(db);
  const clock = { minute: 0 };
  const now = () => new Date(T0 + clock.minute * 60_000);
  const events = new EventLog(db, { now });
  const registry = new DetectorRegistry<DetectorInput>((e) => {
    throw e;
  });
  const incidents = new Incidents({ db, events, now, quietMinutes: () => quietMinutes });
  const f = fake();
  registry.register(f.detector);
  const calls = {
    closed: [] as CloseInput[],
    again: [] as { incident: Incident; why: string }[],
    asked: [] as { incident: Incident; question: string }[],
    ran: [] as { project: string; from: string; to: string }[],
  };
  const verifier = new OperatorVerifier({
    kv: { get: (key) => db.kvGet(key), set: (key, value) => db.kvSet(key, value) },
    now,
    incidents,
    shadow: { close: (input) => calls.closed.push(input) },
    ran: (project, from, to) => {
      calls.ran.push({ project, from, to });
      return ["retry_card"];
    },
    again: (incident, why) => calls.again.push({ incident, why }),
    ask: (incident, question) => calls.asked.push({ incident, question }),
    warn: () => {},
  });
  verifier.init();
  let cursor = 0;
  const changes: LoggedEvent[] = [];
  /** Delivers the log's new `incident.changed` events to the verifier. */
  const deliver = () => {
    for (const stored of events.after(cursor, 500)) {
      cursor = stored.seq;
      const e = stored.event;
      if (e === null || e.kind !== "incident.changed") continue;
      changes.push(e);
      verifier.follow({ at: e.at, data: e.data });
    }
  };
  const t = {
    db,
    f,
    incidents,
    verifier,
    calls,
    changes,
    deliver,
    /** One tick at `minute`: the registry runs, incidents follow its pass, the verifier reads the changes. */
    tick: (minute: number) => {
      clock.minute = minute;
      const pass = registry.run({ now: now(), events: [] });
      incidents.follow(pass, registry.open());
      deliver();
    },
    /** The operator's verified report: the incident is mitigated. */
    mitigate: () => {
      const id = t.only().id;
      incidents.mark(id, "mitigated");
      deliver();
    },
    quiet: () => {
      f.state.firing = false;
      f.state.quiet = true;
    },
    loud: () => {
      f.state.firing = true;
      f.state.quiet = false;
    },
    only: (): Incident => {
      const row = db.get<{ id: number }>("SELECT id FROM incidents ORDER BY id DESC LIMIT 1");
      const incident = row ? incidents.get(row.id) : null;
      if (!incident) throw new Error("no incident");
      return incident;
    },
  };
  return t;
}

describe("operator verification", () => {
  it("closes an incident only after its detector's quiet check held for the configured time", () => {
    const t = setup(30);
    t.tick(0);
    t.mitigate();
    t.quiet();
    t.tick(5);
    t.tick(34);
    expect(t.only().state).toBe("mitigated");
    expect(t.calls.closed).toEqual([]);
    t.tick(35);
    expect(t.only().state).toBe("resolved");
    expect(t.calls.closed).toHaveLength(1);
    expect(t.calls.closed[0]).toMatchObject({
      incident: { id: t.only().id },
      ran: ["retry_card"],
      escalated: false,
    });
    expect(t.calls.ran).toEqual([
      { project: "app", from: new Date(T0).toISOString(), to: new Date(T0 + 35 * 60_000).toISOString() },
    ]);
  });

  it("does not close an incident whose detector sees the problem again before the quiet time is over", () => {
    const t = setup(30);
    t.tick(0);
    t.quiet();
    t.tick(5);
    t.loud();
    t.tick(20);
    t.quiet();
    t.tick(21);
    t.tick(40);
    expect(t.only().state).toBe("open");
    expect(t.calls.closed).toEqual([]);
    t.tick(51);
    expect(t.calls.closed).toHaveLength(1);
  });

  it("gives a mitigation that did not quiet the detector one more turn", () => {
    const t = setup(30);
    t.tick(0);
    t.mitigate();
    t.quiet();
    t.tick(5);
    t.loud();
    t.tick(10);
    expect(t.only().state).toBe("open");
    expect(t.calls.again).toHaveLength(1);
    expect(t.calls.again[0]?.why).toContain("did not quiet the detector");
    expect(t.calls.asked).toEqual([]);
  });

  it("asks the user one needs_you question when the extra turn did not quiet it either", () => {
    const t = setup(30);
    t.tick(0);
    t.mitigate();
    t.quiet();
    t.tick(5);
    t.loud();
    t.tick(10);
    // The extra turn mitigates again; the detector sees the problem once more.
    t.mitigate();
    t.quiet();
    t.tick(15);
    t.loud();
    t.tick(20);
    expect(t.calls.again).toHaveLength(1);
    expect(t.calls.asked).toHaveLength(1);
    expect(t.calls.asked[0]?.question).toContain("did not hold twice");
    // A third failure asks nothing more.
    t.mitigate();
    t.quiet();
    t.tick(25);
    t.loud();
    t.tick(30);
    expect(t.calls.again).toHaveLength(1);
    expect(t.calls.asked).toHaveLength(1);
  });

  it("closes an incident the user was asked about as escalated", () => {
    const t = setup(30);
    t.tick(0);
    for (const minute of [5, 15]) {
      t.mitigate();
      t.quiet();
      t.tick(minute);
      t.loud();
      t.tick(minute + 5);
    }
    t.quiet();
    t.tick(30);
    t.tick(60);
    expect(t.only().state).toBe("resolved");
    expect(t.calls.closed[0]?.escalated).toBe(true);
  });

  it("does nothing for an event delivered again", () => {
    const t = setup(30);
    t.tick(0);
    t.mitigate();
    t.quiet();
    t.tick(5);
    t.loud();
    t.tick(10);
    const reopened = t.changes.find((e) => e.kind === "incident.changed" && e.data.from === "mitigated");
    if (reopened?.kind !== "incident.changed") throw new Error("no reopening");
    t.verifier.follow({ at: reopened.at, data: reopened.data });
    expect(t.calls.again).toHaveLength(1);
    expect(t.calls.asked).toEqual([]);
  });

  it("ignores incident changes from before it began", () => {
    const t = setup(30);
    t.db.kvSet(OPERATOR_VERIFY_SINCE, new Date(T0 + 60 * 60_000).toISOString());
    t.tick(0);
    t.mitigate();
    t.quiet();
    t.tick(5);
    t.loud();
    t.tick(10);
    expect(t.calls.again).toEqual([]);
  });
});

describe("verifyDecision", () => {
  it("closes on a resolution only", () => {
    expect(verifyDecision({ from: "mitigated", to: "resolved" }, null)).toEqual({ kind: "close" });
    expect(verifyDecision({ from: "open", to: "mitigated" }, null).kind).toBe("none");
    expect(verifyDecision({ from: null, to: "open" }, null).kind).toBe("none");
  });

  it("gives one more turn, then asks, then does nothing", () => {
    const failed = { from: "mitigated", to: "open" } as const;
    expect(verifyDecision(failed, null)).toEqual({ kind: "again" });
    expect(verifyDecision(failed, "again")).toEqual({ kind: "ask" });
    expect(verifyDecision(failed, "asked").kind).toBe("none");
  });
});
