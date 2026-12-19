import { Card, type SignalSeverity } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";
import { OPERATOR_HANDLED } from ".";

afterEach(stopHeart);

const OPERATOR = "You are the boros operator";
const isOperator = (opts: StartOptions) => opts.instructions.includes(OPERATOR);

const goodReport = (verified: boolean) =>
  [
    "Done.",
    "```boros-operator",
    JSON.stringify({
      diagnose: "Three cards hit the same broken fixture.",
      mitigate: "Paused the interviews so no more cards start into it.",
      fix: "Filed nothing: the fixture is already fixed on main.",
      verify: "No card blocked since.",
      verified,
    }),
    "```",
  ].join("\n");

/**
 * A heart whose operator sessions (told apart by their protocol) call `calls` on their first turn and answer `reply`;
 * the `operator` row of the routing matrix plays the fake runtime, as the head's row does in the test setup.
 */
function operatorHeart(
  calls: Array<{ tool: string; input: unknown }> = [],
  reply = goodReport(true),
  /** Runs as the operator's first turn starts, before its tool calls. */
  onTurn: () => void = () => {},
) {
  const t = setup({
    inspect: (opts, _text, turn) => {
      if (!isOperator(opts) || turn !== 0) return undefined;
      onTurn();
      return calls;
    },
    respond: (opts) =>
      isOperator(opts)
        ? reply
        : opts.level === "planner"
          ? "ok"
          : opts.level === "investigator"
            ? approve
            : report("done", { lessons: [] }),
  });
  // The operator is off by default (ADR 0087's gating): these tests turn it on.
  t.settings.update({
    routing: { matrix: { operator: t.settings.get().routing.matrix.head } },
    incidents: { operator: { enabled: true } },
  });
  /** Open an incident of `detector` in the test project, as a detector's signal does. */
  const open = (detector: string, severity: SignalSeverity = "warning") => {
    const now = t.heart.now().toISOString();
    const signal = {
      detector,
      key: "app",
      project: "app",
      card: null,
      severity,
      summary: `${detector} saw a problem in app`,
      evidence: { events: [], facts: { blocked: 3 } },
      openedAt: now,
      seenAt: now,
    };
    // These tests exercise the acting operator: shadow mode (ADR 0087) is covered in heart/operator-shadow.test.ts.
    const record = { mode: "acting", hits: 0, misses: 0, streak: 0, proposals: [] };
    t.heart.d.db.kvSet(`operator.type.${detector}`, JSON.stringify(record));
    const [change] = t.heart.incidents.follow({ raised: [signal], cleared: [] }, []);
    if (!change) throw new Error("no incident opened");
    return change.incident;
  };
  const settle = async () => {
    await t.heart.eventConsumers.idle();
    await t.heart.operator.idle();
  };
  const operatorSessions = () => t.fake.sessions.filter(isOperator);
  const operatorRows = () =>
    t.db.all<{ id: string; role: string; kind: string }>(
      "SELECT id, role, kind FROM sessions WHERE role = 'operator'",
    );
  return { ...t, open, settle, operatorSessions, operatorRows };
}

describe("the operator's wake-up (HEART-130)", () => {
  it("starts one operator session with the type's runbook when a non-mechanical incident opens", async () => {
    const t = operatorHeart();
    const incident = t.open("bursts");
    await t.settle();
    const sessions = t.operatorSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.instructions).toContain("# Runbook: bursts");
    expect(sessions[0]?.instructions).toContain("A burst of blocked cards");
    expect(t.operatorRows()).toEqual([expect.objectContaining({ role: "operator", kind: "rescue" })]);
    // Its first turn is the incident.
    const first = t.fake.messages.find((m) => m.text.includes(`Incident: #${incident.id}`))?.text;
    expect(first).toContain("Type (detector): bursts");
  });

  it("starts only one session for an incident whose event is delivered again", async () => {
    const t = operatorHeart();
    const incident = t.open("bursts");
    await t.settle();
    t.heart.operator.wake({
      at: t.heart.now().toISOString(),
      data: { incident: incident.id, from: null, to: "open" },
    });
    await t.settle();
    expect(t.operatorSessions()).toHaveLength(1);
    expect(t.db.kvGet(`${OPERATOR_HANDLED}${incident.id}`)).not.toBeNull();
  });

  it("applies a mechanical type's remedy in code and starts no session", async () => {
    const t = operatorHeart();
    const incident = t.open("stalls");
    await t.settle();
    expect(t.operatorSessions()).toHaveLength(0);
    expect(t.operatorRows()).toHaveLength(0);
    expect(t.db.kvGet(`${OPERATOR_HANDLED}${incident.id}`)).toBe("remedy");
    // The stall watch's own code is the remedy: the incident's state stays its consumers'.
    expect(t.heart.incidents.get(incident.id)?.state).toBe("open");
    expect(
      t.logged.some((line) => line.includes("is mechanical, no session") && line.includes("stall watch")),
    ).toBe(true);
  });

  it("uses the generic runbook for a type without its own", async () => {
    const t = operatorHeart();
    t.open("some-new-detector");
    await t.settle();
    expect(t.operatorSessions()[0]?.instructions).toContain("# Runbook: incident");
  });
});

/** A backlog card the operator's tool call changes. */
async function withCard(t: ReturnType<typeof operatorHeart>): Promise<void> {
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", status: "backlog", createdAt: "2026-12-01T00:00:00Z" }),
  );
  await t.heart.cards(project);
}

describe("the operator's report and actions (HEART-130)", () => {
  it("runs an action through the head's command as a tool call, with the incident as reason, listed in the digest with undo", async () => {
    const t = operatorHeart([
      {
        tool: "boros_update_card",
        input: {
          card: "APP-1",
          reason: "name the broken fixture",
          changes: { title: "Renamed by the operator" },
        },
      },
    ]);
    await withCard(t);
    const incident = t.open("bursts");
    await t.settle();
    expect(t.fake.inspections.map((i) => [i.tool, i.output])).toEqual([
      ["boros_update_card", expect.not.stringMatching(/failed|refused/)],
    ]);
    // The same persisted one-action batch a head's tool call runs.
    expect(t.db.all<{ state: string }>("SELECT state FROM head_actions")).toEqual([{ state: "done" }]);
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Renamed by the operator");
    const entry = t.heart.undoLog.list("app").find((e) => e.action === "update_card");
    expect(entry?.summary).toContain(`Incident #${incident.id} (bursts): name the broken fixture`);
    expect(entry?.undoable).toBe(true);
    const digest = await t.heart.digest.view("app");
    expect(JSON.stringify(digest)).toContain(`Incident #${incident.id} (bursts)`);
  });

  it("tells the four-step report with the actions in the Boros Head chat and marks a verified incident mitigated", async () => {
    const t = operatorHeart([
      {
        tool: "boros_update_card",
        input: {
          card: "APP-1",
          reason: "name the broken fixture",
          changes: { title: "Renamed by the operator" },
        },
      },
    ]);
    await withCard(t);
    const head = t.heart.head("app");
    const incident = t.open("bursts");
    await t.settle();
    const told = t.heart.sessions
      .messages(head.id)
      .map((m) => m.text)
      .find((text) => text.startsWith("### Operator report"));
    expect(told).toBeDefined();
    for (const step of ["**Diagnose.**", "**Mitigate.**", "**Fix.**", "**Verify.**"])
      expect(told).toContain(step);
    expect(told).toContain("`boros_update_card`");
    expect(t.heart.incidents.get(incident.id)?.state).toBe("mitigated");
    expect(t.operatorRows().every((r) => t.heart.sessions.get(r.id)?.state === "ended")).toBe(true);
  });

  it("asks once more for a missing report, then says the incident stays open", async () => {
    const t = operatorHeart([], "I looked around.");
    const head = t.heart.head("app");
    const incident = t.open("bursts");
    await t.settle();
    expect(t.fake.messages.filter((m) => m.text.includes("no valid `boros-operator` report"))).toHaveLength(
      1,
    );
    const told = t.heart.sessions
      .messages(head.id)
      .map((m) => m.text)
      .find((text) => text.startsWith("### Operator report"));
    expect(told).toContain("without its four-step report");
    expect(t.heart.incidents.get(incident.id)?.state).toBe("open");
  });
});

describe("the operator's stops (HEART-130)", () => {
  it("starts no operator session while the kill switch covers the project", async () => {
    const t = operatorHeart();
    t.heart.safety.engage("app", "a test of the kill switch");
    t.open("bursts");
    await t.settle();
    expect(t.operatorSessions()).toHaveLength(0);
  });

  it("starts no operator session while the project's circuit breaker is open", async () => {
    const t = operatorHeart();
    t.heart.safety.mainRed("app", "main is red");
    expect(t.heart.safety.breakers.isOpen("app")).toBe(true);
    t.open("bursts");
    await t.settle();
    expect(t.operatorSessions()).toHaveLength(0);
  });

  it("starts no operator session when incidents.operator.enabled is false", async () => {
    const t = operatorHeart();
    t.settings.update({ incidents: { operator: { enabled: false } } });
    t.open("bursts");
    await t.settle();
    expect(t.operatorSessions()).toHaveLength(0);
  });

  it("is off until turned on: the defaults never wake it", async () => {
    const t = operatorHeart();
    t.settings.reset("incidents.operator.enabled");
    expect(t.settings.get().incidents.operator.enabled).toBe(false);
    t.open("bursts");
    await t.settle();
    expect(t.operatorSessions()).toHaveLength(0);
  });

  it("runs one operator session per project at a time", async () => {
    const t = operatorHeart();
    t.open("bursts");
    t.open("throughput");
    await t.settle();
    expect(t.operatorSessions()).toHaveLength(1);
    expect(t.logged.some((line) => line.includes("an operator run of its project is in progress"))).toBe(
      true,
    );
  });

  it("refuses the operator's tools once the kill switch engages during its run", async () => {
    let engage = () => {};
    const t = operatorHeart(
      [
        {
          tool: "boros_update_card",
          input: {
            card: "APP-1",
            reason: "name the broken fixture",
            changes: { title: "Renamed by the operator" },
          },
        },
      ],
      goodReport(true),
      () => engage(),
    );
    // The kill switch engages after the wake-up's own check, as the operator's turn starts.
    engage = () => void t.heart.safety.engage("app", "a test of the kill switch");
    t.open("bursts");
    await t.settle();
    expect(t.fake.inspections[0]?.output).toMatch(/refused: the operator is stopped/);
    expect(t.heart.undoLog.list("app").some((e) => e.action === "update_card")).toBe(false);
  });
});

describe("the operator's routing (HEART-130)", () => {
  it("routes the operator's sessions by the operator row of the routing matrix", async () => {
    const t = operatorHeart();
    // The defaults' operator row: Claude, which has no adapter in the tests, while the head's row plays the fake.
    t.settings.update({
      routing: {
        matrix: { operator: { ...t.settings.get().routing.matrix.operator, default: ["claude-opus"] } },
      },
    });
    const head = t.heart.head("app");
    t.open("bursts");
    await t.settle();
    expect(t.operatorSessions()).toHaveLength(0);
    const told = t.heart.sessions
      .messages(head.id)
      .map((m) => m.text)
      .find((text) => text.startsWith("### Operator report"));
    expect(told).toMatch(/its session could not start: no usable AI for role "operator"/);
  });

  it("has an operator row in the default routing matrix", () => {
    const t = operatorHeart();
    expect(Object.keys(t.settings.get().routing.matrix)).toContain("operator");
  });
});

describe("the operator's budget in its wake-up (boros#1455)", () => {
  const HOUR = 60 * 60_000;

  /**
   * A heart on a clock the test moves, with the operator on and one turn an hour; incidents open as signals do. The
   * operator answers `reply`, after `during` ran (what its turn spends meanwhile).
   */
  function budgetHeart(
    operator: { turnsPerHour?: number; tokensPerDay?: number } = { turnsPerHour: 1 },
    reply = goodReport(true),
    during: () => void = () => {},
  ) {
    let clock = new Date("2026-12-19T10:00:00.000Z");
    const t = setup(
      {
        respond: (opts) => {
          if (!isOperator(opts))
            return opts.level === "planner"
              ? "ok"
              : opts.level === "investigator"
                ? approve
                : report("done", { lessons: [] });
          during();
          return reply;
        },
      },
      undefined,
      { now: () => clock },
    );
    t.settings.update({
      routing: { matrix: { operator: t.settings.get().routing.matrix.head } },
      incidents: { operator: { enabled: true } },
      feast: { operator },
    });
    const signal = (detector: string, severity: SignalSeverity) => {
      const now = t.heart.now().toISOString();
      return {
        detector,
        key: "app",
        project: "app",
        card: null,
        severity,
        summary: `${detector} saw a problem in app`,
        evidence: { events: [], facts: { blocked: 3 } },
        openedAt: now,
        seenAt: now,
      };
    };
    const open = (detector: string, severity: SignalSeverity) => {
      const [change] = t.heart.incidents.follow({ raised: [signal(detector, severity)], cleared: [] }, []);
      if (!change) throw new Error("no incident opened");
      return change.incident;
    };
    /** The detector's signal clears and stays quiet past `incidents.quietMinutes`: its incident is resolved. */
    const resolve = (detector: string, severity: SignalSeverity) => {
      t.heart.incidents.follow({ raised: [], cleared: [signal(detector, severity)] }, []);
      clock = new Date(clock.getTime() + (t.settings.get().incidents.quietMinutes + 1) * 60_000);
      t.heart.incidents.follow({ raised: [], cleared: [] }, []);
    };
    const settle = async () => {
      await t.heart.eventConsumers.idle();
      await t.heart.operator.idle();
    };
    /** The incidents the operator's sessions were started for, in order, from each session's first message. */
    const woken = () =>
      t.fake.messages
        .map((m) => /Incident: #(\d+)/.exec(m.text)?.[1])
        .filter((id) => id !== undefined)
        .map(Number);
    const advance = (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    };
    const queued = () => t.heart.operatorBudget.view().queued.map((q) => q.incident);
    return { ...t, open, resolve, settle, woken, advance, queued };
  }

  it("charges each operator turn to the budget", async () => {
    const t = budgetHeart({ turnsPerHour: 5 });
    t.open("bursts", "warning");
    await t.settle();
    expect(t.heart.operatorBudget.view().turnsLastHour).toBe(1);
  });

  it("queues an incident past the turn budget and wakes the operator for it on a tick an hour later", async () => {
    const t = budgetHeart();
    const first = t.open("bursts", "warning");
    await t.settle();
    const second = t.open("throughput", "warning");
    await t.settle();
    expect(t.woken()).toEqual([first.id]);
    expect(t.queued()).toEqual([second.id]);
    expect(t.db.kvGet(`${OPERATOR_HANDLED}${second.id}`)).toBeNull();
    expect(t.logged.some((line) => line.includes("waits for the operator's budget"))).toBe(true);

    // Still inside the hour: the tick wakes nobody.
    t.advance(30 * 60_000);
    t.heart.operator.drain();
    await t.settle();
    expect(t.woken()).toEqual([first.id]);

    t.advance(31 * 60_000);
    await t.heart.tick();
    await t.settle();
    expect(t.woken()).toEqual([first.id, second.id]);
    expect(t.queued()).toEqual([]);
    expect(t.db.kvGet(`${OPERATOR_HANDLED}${second.id}`)).not.toBeNull();
  });

  it("queues an incident past the token budget", async () => {
    const t = budgetHeart({ turnsPerHour: 12, tokensPerDay: 1_000 });
    t.heart.operatorBudget.charge(1_000);
    const incident = t.open("bursts", "critical");
    await t.settle();
    expect(t.woken()).toEqual([]);
    expect(t.queued()).toEqual([incident.id]);
    expect(t.logged.some((line) => line.includes("feast.operator.tokensPerDay"))).toBe(true);
  });

  it("wakes the operator for the most severe waiting incident first", async () => {
    const t = budgetHeart();
    t.heart.operatorBudget.charge(0);
    const warning = t.open("bursts", "warning");
    t.advance(60_000);
    const critical = t.open("throughput", "critical");
    await t.settle();
    expect(t.woken()).toEqual([]);
    expect(t.queued()).toEqual([critical.id, warning.id]);

    // An hour on there is room for one turn: the critical incident takes it, and the warning waits for the next.
    t.advance(HOUR);
    t.heart.operator.drain();
    await t.settle();
    expect(t.woken()).toEqual([critical.id]);
    expect(t.queued()).toEqual([warning.id]);

    t.advance(HOUR + 60_000);
    t.heart.operator.drain();
    await t.settle();
    expect(t.woken()).toEqual([critical.id, warning.id]);
  });

  it("at 90% of the quota window wakes the operator only for a flow-stopping incident", async () => {
    const t = budgetHeart({ turnsPerHour: 12 });
    const reading = (utilization: number) =>
      t.heart.usage.onRateLimit("fake", {
        type: "rate_limit",
        window: "session",
        windowMinutes: 300,
        utilization,
        resetsAt: new Date(t.heart.now().getTime() + 5 * HOUR).toISOString(),
        rejected: false,
        source: "test",
      });
    reading(0.9);
    const warning = t.open("bursts", "warning");
    await t.settle();
    expect(t.woken()).toEqual([]);
    expect(t.queued()).toEqual([warning.id]);
    expect(t.logged.some((line) => line.includes("only flow-stopping incidents wake the operator"))).toBe(
      true,
    );

    const critical = t.open("throughput", "critical");
    await t.settle();
    expect(t.woken()).toEqual([critical.id]);

    // The window has room again: the warning wakes the operator at the next drain.
    reading(0.2);
    t.heart.operator.drain();
    await t.settle();
    expect(t.woken()).toEqual([critical.id, warning.id]);
  });

  it("gives a room freed between drains to the queued critical incident, not to a warning opening then", async () => {
    const t = budgetHeart();
    t.heart.operatorBudget.charge(0);
    const critical = t.open("throughput", "critical");
    await t.settle();
    expect(t.queued()).toEqual([critical.id]);

    // The hour passes with no tick in between; a warning opens first.
    t.advance(HOUR + 60_000);
    const warning = t.open("bursts", "warning");
    await t.settle();
    expect(t.woken()).toEqual([critical.id]);
    expect(t.queued()).toEqual([warning.id]);
    expect(t.heart.operatorBudget.view().turnsLastHour).toBe(1);
  });

  it("ranks a queued incident by the severity it rose to when a warning opens before the next drain", async () => {
    const t = budgetHeart();
    t.heart.operatorBudget.charge(0);
    const first = t.open("throughput", "info");
    await t.settle();
    expect(t.queued()).toEqual([first.id]);
    // Its signal is read again as critical: the same incident, with no new opening.
    const risen = t.open("throughput", "critical");
    expect(risen.id).toBe(first.id);
    await t.settle();
    expect(t.heart.operatorBudget.view().queued.map((q) => q.severity)).toEqual(["info"]);

    t.advance(HOUR + 60_000);
    const warning = t.open("bursts", "warning");
    await t.settle();
    expect(t.woken()).toEqual([first.id]);
    expect(t.queued()).toEqual([warning.id]);
  });

  it("sends no follow-up for a missing report at the hourly turn limit", async () => {
    const t = budgetHeart({ turnsPerHour: 1 }, "I looked around.");
    const head = t.heart.head("app");
    t.open("bursts", "warning");
    await t.settle();
    expect(t.fake.messages.filter((m) => m.text.includes("no valid `boros-operator` report"))).toEqual([]);
    expect(t.heart.operatorBudget.view().turnsLastHour).toBe(1);
    const told = t.heart.sessions
      .messages(head.id)
      .map((m) => m.text)
      .find((text) => text.startsWith("### Operator report"));
    expect(told).toContain("it was not asked again");
    expect(told).toContain("feast.operator.turnsPerHour");
  });

  it("sends no follow-up for a missing report once the first reply used up the daily tokens", async () => {
    let t: ReturnType<typeof budgetHeart> | null = null;
    // The first turn spends the rest of the day's tokens.
    t = budgetHeart({ turnsPerHour: 12, tokensPerDay: 1_000 }, "I looked around.", () =>
      t?.heart.operatorBudget.charge(1_000, 0),
    );
    const head = t.heart.head("app");
    t.open("bursts", "critical");
    await t.settle();
    expect(t.fake.messages.filter((m) => m.text.includes("no valid `boros-operator` report"))).toEqual([]);
    expect(t.heart.operatorBudget.view().turnsLastHour).toBe(1);
    const told = t.heart.sessions
      .messages(head.id)
      .map((m) => m.text)
      .find((text) => text.startsWith("### Operator report"));
    expect(told).toContain("feast.operator.tokensPerDay");
  });

  it("forgets a waiting incident that was resolved meanwhile", async () => {
    const t = budgetHeart();
    t.heart.operatorBudget.charge(0);
    const incident = t.open("bursts", "warning");
    await t.settle();
    expect(t.queued()).toEqual([incident.id]);
    t.resolve("bursts", "warning");
    expect(t.heart.incidents.get(incident.id)?.state).toBe("resolved");
    t.advance(HOUR + 60_000);
    t.heart.operator.drain();
    await t.settle();
    expect(t.woken()).toEqual([]);
    expect(t.queued()).toEqual([]);
  });
});
