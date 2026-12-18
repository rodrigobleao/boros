import { Card, type Detector, type LoggedEvent, type Project, type SignalSeverity } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { IDLE_ANOMALY_MS } from "../autopilot/anomaly";
import type { PromptGrowth } from "../detectors/prompt-growth";
import { Heart } from "../heart";
import { MemoryIncidentIssues } from "../incidents";
import { CULPRIT_DETECTOR } from "../update/culprit";
import type { ReleaseLag } from "../update/updater";
import { INCIDENT_NOTIFY_SINCE, POSTMORTEM_PENDING, POSTMORTEM_REQUESTED } from "./incidents";
import { checkReleaseLag, useLagIssues } from "./release-lag";
import { SPEND_ALARM_TITLE } from "./spend-alarm";

afterEach(stopHeart);

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DETECTOR = "test-incident-notify";

/**
 * A heart on an injected clock with a detector the test drives: `occur()` makes it raise its problem on one tick and
 * clear it on the next, so each call is one more occurrence of the same incident.
 */
function harness() {
  let clock = new Date("2026-12-10T10:00:00.000Z");
  const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
  t.settings.update({ incidents: { quietMinutes: 30 } });
  const state = {
    firing: false,
    severity: "warning" as SignalSeverity,
    facts: {} as Record<string, string | boolean>,
  };
  const detector: Detector = {
    name: DETECTOR,
    detect: () =>
      state.firing
        ? [
            {
              detector: DETECTOR,
              key: "app",
              project: "app",
              card: null,
              severity: state.severity,
              summary: "the heart failed to start its sessions",
              evidence: { events: [], facts: { title: "Sessions fail to start", ...state.facts } },
              quiet: () => true,
            },
          ]
        : [],
  };
  t.heart.detectors.register(detector);
  const tickAt = async (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    await t.heart.tick();
  };
  const settle = () => t.heart.eventConsumers.idle();
  const h = {
    t,
    state,
    tickAt,
    /** One more occurrence: raised on one tick, cleared on the next, a second apart. */
    occur: async (severity: SignalSeverity = state.severity) => {
      state.severity = severity;
      state.firing = true;
      await tickAt(SECOND);
      state.firing = false;
      await tickAt(SECOND);
    },
    /** Quiet past incidents.quietMinutes: the incident resolves. */
    resolve: async () => {
      await tickAt(31 * MINUTE);
      await settle();
    },
    settle,
    incidents: () => t.heart.incidents.open().filter((i) => i.detector === DETECTOR),
    notifications: () => t.heart.notifier.list(500).filter((n) => n.title.includes("Sessions fail to start")),
  };
  return h;
}

describe("incident notifications (HEART-183)", () => {
  it("sends two notifications for a burst of 68 occurrences: when it opens and when it resolves", async () => {
    const h = harness();
    for (let i = 0; i < 68; i++) await h.occur("critical");
    await h.settle();
    expect(h.incidents()).toEqual([expect.objectContaining({ count: 68, state: "open" })]);
    expect(h.notifications().map((n) => n.title)).toEqual(["Incident (critical): Sessions fail to start"]);

    await h.resolve();
    expect(h.incidents()).toEqual([]);
    expect(
      h
        .notifications()
        .map((n) => n.title)
        .sort(),
    ).toEqual(["Incident (critical): Sessions fail to start", "Incident resolved: Sessions fail to start"]);
  });

  it("pushes only a critical incident", async () => {
    const h = harness();
    await h.occur("warning");
    await h.settle();
    expect(h.notifications()).toEqual([
      expect.objectContaining({ event: "heart.problem", level: "passive", pushed: 0 }),
    ]);

    await h.occur("critical");
    await h.settle();
    const worse = h.notifications().find((n) => n.title.startsWith("Incident worse (critical)"));
    expect(worse).toMatchObject({ level: "time_sensitive", pushed: 1 });
    expect(h.notifications()).toHaveLength(2);
  });

  it("sends one notification when the incident gets worse and none when it repeats", async () => {
    const h = harness();
    await h.occur("info");
    await h.occur("info");
    await h.occur("warning");
    await h.occur("warning");
    await h.settle();
    expect(h.incidents()).toEqual([expect.objectContaining({ count: 4, severity: "warning" })]);
    expect(h.notifications().map((n) => n.title)).toEqual([
      "Incident worse (warning): Sessions fail to start",
      "Incident (info): Sessions fail to start",
    ]);
  });

  it("sends one notification when an operator mitigates the incident", async () => {
    const h = harness();
    await h.occur("warning");
    await h.settle();
    const [incident] = h.incidents();
    if (!incident) throw new Error("the incident did not open");
    h.t.heart.incidents.mark(incident.id, "mitigated");
    await h.settle();
    expect(h.notifications().map((n) => n.title)).toEqual([
      "Incident mitigated: Sessions fail to start",
      "Incident (warning): Sessions fail to start",
    ]);
  });
});

/** One problem of `detector` raised and cleared at once, as the culprit service reports it: an incident opens. */
function raise(t: ReturnType<typeof setup>, detector: string, severity: SignalSeverity = "warning") {
  const now = t.heart.now().toISOString();
  const signal = {
    detector,
    key: "k",
    project: "",
    card: null,
    severity,
    summary: `${detector} saw a problem`,
    evidence: { events: [], facts: { title: `Problem of ${detector}` } },
    openedAt: now,
    seenAt: now,
  };
  return t.heart.incidents.follow({ raised: [signal], cleared: [signal] }, []);
}

function changesOf(t: ReturnType<typeof setup>): Array<Extract<LoggedEvent, { kind: "incident.changed" }>> {
  return t.heart.events
    .after(0, 1000)
    .flatMap((s) => (s.event?.kind === "incident.changed" ? [s.event] : []));
}

describe("incident notifications delivered again, told elsewhere or from before (HEART-183)", () => {
  it("never stores or pushes a change twice when its event is delivered again", async () => {
    let clock = new Date("2026-12-10T10:00:00.000Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    raise(t, "test-replay", "critical");
    await t.heart.eventConsumers.idle();
    const [change] = changesOf(t);
    if (!change) throw new Error("no incident.changed event");
    clock = new Date(clock.getTime() + 60_000);
    await t.heart.notifyIncidentChange(change);
    const told = t.heart.notifier.list().filter((n) => n.title.includes("Problem of test-replay"));
    expect(told).toEqual([expect.objectContaining({ level: "time_sensitive", pushed: 1 })]);
  });

  it("tells a change made before the first tick", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    raise(t, "test-before-tick");
    await t.heart.eventConsumers.idle();
    expect(t.heart.notifier.list().map((n) => n.title)).toContain(
      "Incident (warning): Problem of test-before-tick",
    );
  });

  it("tells the opening itself when the detector's own alert was never stored", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    raise(t, "spend-rate", "critical");
    await t.heart.eventConsumers.idle();
    expect(t.heart.notifier.list()).toEqual([
      expect.objectContaining({
        title: "Incident (critical): Problem of spend-rate",
        level: "time_sensitive",
        pushed: 1,
      }),
    ]);
  });

  it("sends no incident notification for the culprit of a broken release (ADR 0082)", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    raise(t, CULPRIT_DETECTOR);
    const [incident] = t.heart.incidents.open();
    if (!incident) throw new Error("the incident did not open");
    t.heart.incidents.mark(incident.id, "mitigated");
    await t.heart.eventConsumers.idle();
    expect(t.heart.notifier.list().filter((n) => n.title.startsWith("Incident"))).toEqual([]);
  });

  it("never tells the changes recorded before the notifications began on this database", async () => {
    let clock = new Date("2026-12-10T10:00:00.000Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    // A release without incident notifications recorded this change: their start is recorded after it.
    t.heart.eventConsumers.stop();
    raise(t, "test-history");
    t.heart.stop();
    t.heart.d.db.run("DELETE FROM kv WHERE key = ?", INCIDENT_NOTIFY_SINCE);
    t.heart.d.db.run("DELETE FROM event_consumers");
    clock = new Date(clock.getTime() + 60_000);
    const next = new Heart({ ...t.heart.d });
    replaceHeart(next);
    await next.eventConsumers.idle();
    expect(next.d.db.kvGet(INCIDENT_NOTIFY_SINCE)).toBe(clock.toISOString());
    expect(next.notifier.list().filter((n) => n.title.includes("test-history"))).toEqual([]);
  });
});

/** A heart on a clock the test moves; `later` moves it and runs one tick, then lets the consumers read. */
function onClock(script: Parameters<typeof setup>[0] = { respond: () => report("done", { lessons: [] }) }) {
  let clock = new Date("2026-12-10T10:00:00.000Z");
  const t = setup(script, undefined, { now: () => clock });
  const forward = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  const later = async (ms: number) => {
    forward(ms);
    await t.heart.tick();
    await t.heart.autopilot.settled();
    await t.heart.eventConsumers.idle();
  };
  /** Every notification of an incident change the consumer sent. */
  const incidentNotes = () =>
    t.heart.notifier
      .list(500)
      .filter((n) => n.title.startsWith("Incident"))
      .map((n) => n.title);
  const titled = (title: string) => t.heart.notifier.list(500).filter((n) => n.title === title);
  const incident = (detector: string) => t.heart.incidents.open().find((i) => i.detector === detector);
  return { t, clock: () => clock, forward, later, incidentNotes, titled, incident };
}

/** One session that is not a fang and what it spent, as the ledger stores it: enough to fire the spend alarm. */
function spend(h: ReturnType<typeof onClock>, usd: number): void {
  const at = h.clock().toISOString();
  const id = `s-${at}`;
  h.t.db.run(
    `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at)
     VALUES (?, 'app', 'judge', 'ended', 'judge', 'APP-1', 'fake', 'reasoning', 'judge', ?)`,
    id,
    at,
  );
  h.t.db.run(
    `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
       cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
       project, card_id, session_id, phase, attempt, source, cost_usd, price_table_version)
     VALUES ('1', ?, 'fake', 'fake', 'm', 1000, 100, 0, 0, 0, 0, 'app', 'APP-1', ?, 'judge', 1, 'test', ?, 'v1')`,
    at,
    id,
    usd,
  );
}

/** A Ready card that never starts while the project eats, and nothing explains why: the scheduler's bug. */
async function neverStarts(h: ReturnType<typeof onClock>): Promise<void> {
  const project = h.t.heart.projects.get("app");
  await h.t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-10T00:00:00Z", status: "ready" }),
  );
  await h.t.heart.cards(project);
  h.t.heart.economy.next = () => null;
  h.t.heart.launch = () => {};
  h.t.heart.economy.setEat("app", "eating", null);
}

const MINUTES = 60_000;

describe("incident notifications and the alerts producers send on their own (HEART-183)", () => {
  it("the spend alarm is its incident's one opening notification, time sensitive whatever heart.problem is set to", async () => {
    const h = onClock();
    h.t.settings.update({ notifications: { events: { "heart.problem": "passive" } } });
    spend(h, 20);
    await h.later(0);
    expect(h.incident("spend-rate")).toMatchObject({ severity: "critical", count: 1 });
    expect(h.titled(SPEND_ALARM_TITLE)).toEqual([
      expect.objectContaining({ level: "time_sensitive", pushed: 1 }),
    ]);
    expect(h.incidentNotes()).toEqual([]);
  });

  it("the spend alarm firing again while its incident is open sends nothing and raises the count", async () => {
    const h = onClock();
    h.t.settings.update({ incidents: { quietMinutes: 30 }, spend: { alarm: { coolMinutes: 5 } } });
    spend(h, 20);
    await h.later(0);
    // The spend falls under the limit for a while, then climbs again after the pause, before the incident resolves.
    await h.later(61 * MINUTES);
    await h.later(MINUTES);
    spend(h, 20);
    await h.later(MINUTES);
    expect(h.incident("spend-rate")).toMatchObject({ count: 2, state: "open" });
    expect(h.t.heart.sessions.limiter.paused()?.since).toBe(h.clock().toISOString());
    expect(h.titled(SPEND_ALARM_TITLE)).toHaveLength(1);
    expect(h.incidentNotes()).toEqual([]);
  });

  it("a second spend alarm after the first incident resolved is told once again, within the hour", async () => {
    const h = onClock();
    h.t.settings.update({ incidents: { quietMinutes: 1 }, spend: { alarm: { coolMinutes: 1 } } });
    spend(h, 20);
    await h.later(0);
    await h.later(61 * MINUTES);
    await h.later(MINUTES);
    await h.later(2 * MINUTES);
    expect(h.incident("spend-rate")).toBeUndefined();
    spend(h, 20);
    await h.later(MINUTES);
    expect(h.incident("spend-rate")).toMatchObject({ count: 1 });
    expect(h.titled(SPEND_ALARM_TITLE)).toHaveLength(2);
    expect(h.incidentNotes().filter((title) => !title.startsWith("Incident resolved"))).toEqual([]);
  });

  it("an open circuit breaker is told by its own notification alone", async () => {
    const h = onClock();
    for (const id of ["X-1", "X-2", "X-3"])
      h.t.heart.safety.verdict(
        "app",
        { id, repo: "app" },
        { kind: "code", failing: [`src/${id}.test.ts > works`], signature: id, startedAt: null },
      );
    expect(h.t.heart.safety.breakers.view("app").state).toBe("open");
    await h.later(5_000);
    expect(h.incident("breakers")).toMatchObject({ key: "app", severity: "critical" });
    expect(h.titled("app: circuit breaker opened")).toHaveLength(1);
    expect(h.incidentNotes()).toEqual([]);
  });

  it("a release lag is told by its Needs you alert alone", async () => {
    const h = onClock();
    const start = h.clock().getTime();
    const lag: ReleaseLag = { running: "v0.4.1", newest: "v0.4.2", since: start };
    Object.assign(h.t.heart.updater, { releaseLag: async () => lag, holding: () => false });
    const project: Project = {
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: tempDir("incident-notify-lag"), github: "me/boros" }],
    };
    h.t.heart.projects.upsert(project);
    const issues = new MemoryIncidentIssues((_issue, card) => void h.t.backend.createCard(project, card));
    useLagIssues(h.t.heart, () => issues);
    h.forward(61 * MINUTES);
    await checkReleaseLag(h.t.heart);
    await h.t.heart.idle();
    await h.t.heart.eventConsumers.idle();
    expect(h.incident("release-lag")).toMatchObject({ key: "v0.4.2", severity: "critical" });
    expect(h.titled("boros is behind release v0.4.2")).toHaveLength(1);
    expect(h.incidentNotes()).toEqual([]);
  });

  it("an idle anomaly the heart files as a bug is told by that problem's notification alone", async () => {
    const h = onClock({ respond: () => approve });
    await neverStarts(h);
    await h.later(0);
    await h.later(IDLE_ANOMALY_MS);
    await until(() => h.titled("Problem in the idle anomaly check of app").length > 0);
    await h.t.heart.eventConsumers.idle();
    expect(h.incident("idle")).toMatchObject({ key: "app", severity: "critical" });
    expect(h.titled("Problem in the idle anomaly check of app")).toHaveLength(1);
    expect(h.incidentNotes()).toEqual([]);
  });

  it("tells an idle anomaly's incident itself when the problem's own alert is held back as a repeat", async () => {
    const h = onClock({ respond: () => approve });
    await neverStarts(h);
    // The same problem was told ten minutes ago: its alert now is held back for an hour (FIX-224).
    h.t.heart.notify(
      "heart.problem",
      "Problem in the idle anomaly check of app",
      "Ready cards, quota available and nothing running for 2 minutes in an eating project, yet no card starts and nothing explains why",
    );
    h.forward(10 * MINUTES);
    await h.later(0);
    await h.later(IDLE_ANOMALY_MS);
    await until(() => h.incident("idle") !== undefined);
    await h.t.heart.eventConsumers.idle();
    expect(h.titled("Problem in the idle anomaly check of app")).toHaveLength(1);
    expect(h.incidentNotes()).toHaveLength(1);
    expect(h.incidentNotes()[0]).toMatch(/^Incident \(critical\): app has Ready cards and nothing running/);
  });

  it("a waiting case the heart causes is told by that problem's notification alone", async () => {
    const h = onClock({ respond: (opts) => (opts.level === "planner" ? "ok" : approve) });
    h.t.heart.head("app");
    await neverStarts(h);
    await h.later(0);
    await h.later(15 * MINUTES);
    await until(() => h.titled("Problem in the waiting-on-human detector of app").length > 0);
    await h.t.heart.eventConsumers.idle();
    expect(h.incident("waiting-on-human")).toMatchObject({ severity: "critical" });
    expect(h.titled("Problem in the waiting-on-human detector of app")).toHaveLength(1);
    expect(h.incidentNotes()).toEqual([]);
  });

  it("prompt growth is one passive notification, and none when the role grows again while its incident is open", async () => {
    const h = onClock();
    h.t.settings.update({ incidents: { quietMinutes: 30 } });
    const grown: PromptGrowth = {
      role: "fang",
      recentTokens: 1280,
      baselineTokens: 1000,
      pct: 28,
      recentSessions: 3,
      baselineSessions: 9,
    };
    let growth: PromptGrowth[] = [grown];
    h.t.heart.sessions.promptSizes.growth = () => growth;
    await h.later(0);
    const told = () => h.t.heart.notifier.list(500).filter((n) => n.title.includes("fixed prompt of fang"));
    expect(told()).toEqual([
      expect.objectContaining({
        title: "Incident (warning): the fixed prompt of fang sessions grew 28% (~1000 → ~1280 tokens)",
        event: "heart.problem",
        level: "passive",
        pushed: 0,
      }),
    ]);
    // The growth stops holding at the next reading and is back at the one after, before the incident resolves.
    growth = [];
    await h.later(10 * MINUTES);
    await h.later(1_000);
    growth = [grown];
    await h.later(10 * MINUTES);
    expect(h.incident("prompt-growth")).toMatchObject({ key: "fang", count: 2 });
    expect(told()).toHaveLength(1);
  });
});

describe("incident notifications in the digest (boros#1237)", () => {
  const incidentItems = async (h: ReturnType<typeof harness>) =>
    (await h.t.heart.digest.view("app")).items.filter((i) => i.ref.startsWith("incident:"));

  it("puts a non-critical incident's notification in the digest, with its summary and count", async () => {
    const h = harness();
    await h.occur("info");
    await h.occur("info");
    await h.occur("warning");
    await h.settle();
    expect(await incidentItems(h)).toEqual([
      expect.objectContaining({
        kind: "note",
        title: "Incident (warning, open, worse): Sessions fail to start",
        detail: "the heart failed to start its sessions (3 occurrences)",
      }),
    ]);

    await h.resolve();
    expect(await incidentItems(h)).toEqual([
      expect.objectContaining({
        title: "Incident (warning, resolved): Sessions fail to start",
        detail: "the heart failed to start its sessions (3 occurrences)",
      }),
    ]);
  });

  it("brings an acknowledged incident note back to the digest when the incident changes again", async () => {
    const h = harness();
    await h.occur("info");
    await h.settle();
    const [first] = await incidentItems(h);
    expect(first).toBeDefined();
    h.t.heart.digest.acknowledge("app", [first?.id ?? 0]);
    expect(await incidentItems(h)).toEqual([]);

    await h.occur("warning");
    await h.settle();
    expect(await incidentItems(h)).toEqual([
      expect.objectContaining({ title: "Incident (warning, open, worse): Sessions fail to start" }),
    ]);
  });

  it("adds no incident note for a circuit breaker, which notes its own states in the digest", async () => {
    const h = onClock();
    for (const id of ["X-1", "X-2", "X-3"])
      h.t.heart.safety.verdict(
        "app",
        { id, repo: "app" },
        { kind: "code", failing: [`src/${id}.test.ts > works`], signature: id, startedAt: null },
      );
    const { halfOpenAt } = h.t.heart.safety.breakers.view("app");
    h.forward(Date.parse(halfOpenAt ?? "") - h.clock().getTime());
    await h.later(1_000);
    expect(h.incident("breakers")).toMatchObject({ key: "app", severity: "warning" });
    const notes = (await h.t.heart.digest.view("app")).items.filter((i) => i.kind === "note");
    expect(notes.map((i) => i.title)).toEqual(["Circuit breaker opened"]);
  });

  it("leaves a critical incident, already pushed, out of the digest", async () => {
    const h = harness();
    await h.occur("critical");
    await h.occur("critical");
    await h.settle();
    expect(h.notifications()).toEqual([expect.objectContaining({ level: "time_sensitive", pushed: 1 })]);
    await h.resolve();
    expect(h.notifications()).toHaveLength(2);
    expect(await incidentItems(h)).toEqual([]);
  });
});

describe("postmortem requests for resolved incidents (boros#1238)", () => {
  /** The postmortem requests the head of "app" receives at its next turn, from its boros facts. */
  const headReceives = (heart: Heart): string[] => {
    const facts = heart.headFacts(heart.head("app")) ?? "";
    return facts.split("\n").filter((line) => line.includes("needs a postmortem"));
  };
  const resolutions = (heart: Heart) =>
    heart.events
      .after(0, 10_000)
      .flatMap(({ event }) =>
        event?.kind === "incident.changed" && event.data.to === "resolved" ? [event] : [],
      );

  it("asks the head for exactly one postmortem when a resolved incident meets the rule", async () => {
    const h = harness();
    h.state.facts = { lostData: true };
    await h.occur("warning");
    await h.occur("warning");
    await h.settle();
    expect(headReceives(h.t.heart)).toEqual([]);

    await h.resolve();
    // The resolution delivered again (ADR 0072) asks nothing more.
    const resolved = resolutions(h.t.heart);
    expect(resolved).toHaveLength(1);
    for (const event of resolved) h.t.heart.requestPostmortem(event);

    const head = h.t.heart.head("app");
    expect(headReceives(h.t.heart)).toEqual([expect.stringContaining("needs a postmortem: it lost data")]);
    expect(headReceives(h.t.heart)).toEqual([]);
    for (const event of resolved) h.t.heart.requestPostmortem(event);
    expect(headReceives(h.t.heart)).toEqual([]);
    const kept = h.t.heart.d.db.all<{ text: string }>(
      "SELECT text FROM messages WHERE session_id = ? AND text LIKE '%needs a postmortem%'",
      head.id,
    );
    expect(kept).toHaveLength(1);
  });

  it("keeps a postmortem request across a restart until the head takes it", async () => {
    const h = harness();
    h.state.facts = { lostData: true };
    await h.occur("warning");
    await h.resolve();

    h.t.heart.stop();
    const next = new Heart({ ...h.t.heart.d });
    replaceHeart(next);
    await next.eventConsumers.idle();
    expect(headReceives(next)).toEqual([expect.stringContaining("needs a postmortem: it lost data")]);
    expect(headReceives(next)).toEqual([]);
  });

  it("stores neither the mark nor the request when the transaction fails, and asks once on the retry", async () => {
    const h = harness();
    h.state.facts = { lostData: true };
    await h.occur("warning");
    const db = h.t.heart.d.db;
    const kvSet = db.kvSet.bind(db);
    let failures = 1;
    db.kvSet = (key, value) => {
      kvSet(key, value);
      if (key.startsWith(POSTMORTEM_REQUESTED) && failures-- > 0) throw new Error("the disk is full");
    };
    await h.resolve();
    const [resolved] = resolutions(h.t.heart);
    if (!resolved) throw new Error("the incident did not resolve");
    const mark = `${POSTMORTEM_REQUESTED}${resolved.data.incident}`;
    const pending = `${POSTMORTEM_PENDING}${resolved.data.incident}`;
    // The failed write rolled the request back with its mark.
    expect(failures).toBe(0);
    expect(db.kvGet(pending)).toBeNull();
    // The consumer's retry of the same event (ADR 0072) stores it once.
    await until(() => db.kvGet(mark) !== null);
    await h.settle();
    h.t.heart.requestPostmortem(resolved);
    expect(headReceives(h.t.heart)).toHaveLength(1);
  });

  it("asks for no postmortem when a resolved incident meets none of the rules", async () => {
    const h = harness();
    await h.occur("warning");
    await h.resolve();
    expect(h.incidents()).toEqual([]);
    expect(headReceives(h.t.heart)).toEqual([]);
  });

  it("asks for a postmortem when an incident that was critical resolves as a warning", async () => {
    const h = harness();
    await h.occur("critical");
    await h.occur("warning");
    expect(h.incidents()).toEqual([expect.objectContaining({ severity: "warning" })]);

    await h.resolve();
    expect(headReceives(h.t.heart)).toEqual([
      expect.stringContaining("needs a postmortem: it was critical."),
    ]);
  });

  it("asks for a postmortem when a later reading no longer says the incident lost data", async () => {
    const h = harness();
    h.state.facts = { lostData: true, foundBy: "user" };
    await h.occur("warning");
    h.state.facts = {};
    await h.occur("warning");

    await h.resolve();
    expect(headReceives(h.t.heart)).toEqual([
      expect.stringContaining("needs a postmortem: it lost data, the user found it before boros did."),
    ]);
  });
});
