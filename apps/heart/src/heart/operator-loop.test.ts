import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { LADDER_GRACE_MS } from "../autopilot/ladder";
import { Heart } from "../heart";
import { INSTRUCTION_FENCE } from "../operator/blocked-retry";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

const DIAGNOSIS = "# A blocked card to diagnose";
const isDiagnosis = (opts: StartOptions) => opts.instructions.includes(DIAGNOSIS);

const REASON = "The review still requests changes after the rescue round: F1, F2.";

const GOOD = [
  "The fang never answered finding F2.",
  `\`\`\`${INSTRUCTION_FENCE}`,
  JSON.stringify({
    change: "Answer F2 in src/parse.ts: reject an empty header",
    keep: "the passing tests in src/parse.test.ts",
    done: "the test 'rejects an empty header' passes",
  }),
  "```",
].join("\n");

/**
 * A heart on a clock the test moves, with APP-1 blocked for `review_exhausted` after its rescue round and no automatic
 * retry pending: the stop the operator diagnoses before the ladder's rewrite. The diagnosis session answers `reply`.
 */
async function blockedHeart(reply: string, enabled = true) {
  let clock = new Date("2026-12-19T10:00:00.000Z");
  const t = setup(
    {
      respond: (opts) =>
        isDiagnosis(opts)
          ? reply
          : opts.level === "investigator"
            ? approve
            : opts.level === "planner"
              ? "ok"
              : report("done", { lessons: [] }),
    },
    undefined,
    { now: () => clock },
  );
  t.settings.update({
    routing: { matrix: { operator: t.settings.get().routing.matrix.head } },
    incidents: { operator: { enabled } },
  });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-19T00:00:00Z", status: "blocked" }),
  );
  t.heart.recovery.spendRescue("app", "APP-1");
  t.heart.recovery.record("app", "APP-1", "review_exhausted", REASON, { kind: "digest", why: "its limit" });
  /** Move the clock, then one tick of the heart and the blocked-card pass it starts in the background. */
  const later = async (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    await t.heart.tick();
    await t.heart.autopilot.settled();
  };
  const status = () => t.backend.cards.get("app/APP-1")?.status;
  const comments = () => t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
  const diagnoses = () => t.fake.sessions.filter(isDiagnosis);
  return { ...t, project, later, status, comments, diagnoses };
}

describe("the operator's blocked-card diagnosis in the heart's tick (boros#1455)", () => {
  it("retries a review_exhausted card with the operator's instruction before the ladder rewrites it", async () => {
    const t = await blockedHeart(GOOD);
    await t.later(0);

    expect(t.diagnoses()).toHaveLength(1);
    expect(t.status()).toBe("ready");
    const retry = t.comments().at(-1) ?? "";
    expect(retry).toContain("### boros retries this card");
    expect(retry).toContain("**Change:** Answer F2 in src/parse.ts: reject an empty header");
    expect(retry).toContain("**Do not touch:** the passing tests in src/parse.test.ts");
    expect(retry).toContain("**Done when:** the test 'rejects an empty header' passes");
    // The retry is the operator's, not the ladder's rewrite, and its session is a read-only operator session.
    expect(retry).not.toContain("Autopilot (FIX-61)");
    expect(t.heart.autopilot.store.last("app", "APP-1", "review_exhausted")).toBeNull();
    expect(
      t.db.all<{ role: string; kind: string }>("SELECT role, kind FROM sessions WHERE role = 'operator'"),
    ).toEqual([{ role: "operator", kind: "judge" }]);
    // The operator read the stop reason, and its turn was charged to its budget.
    expect(t.fake.messages.some((m) => m.text.includes(REASON) && m.text.includes("## Diff"))).toBe(true);
    expect(t.heart.operatorBudget.view().turnsLastHour).toBe(1);

    // Past the ladder's grace nothing rewrites it: the card is no longer blocked.
    await t.later(LADDER_GRACE_MS);
    expect(t.heart.autopilot.store.last("app", "APP-1", "review_exhausted")).toBeNull();
    expect(t.diagnoses()).toHaveLength(1);
  });

  it("narrates the operator's retry of a blocked card and posts nothing in the Boros Head chat", async () => {
    const t = await blockedHeart(GOOD);
    const head = t.heart.head("app");
    const published: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message" && m.message.sessionId === head.id) published.push(m.message.text);
    });
    await t.later(0);
    expect(t.status()).toBe("ready");
    await t.heart.eventConsumers.idle();

    const narrated = t.heart.narrator
      .list("app")
      .filter((n) => n.kind === "card.status_changed" && n.card === "APP-1")
      .map((n) => n.what);
    expect(narrated).toContain("card APP-1 moved from blocked to ready.");
    expect([...t.heart.sessions.messages(head.id).map((m) => m.text), ...published]).toEqual([]);
    // The head still hears of it with its next turn.
    expect(
      t.heart.headNotes.get(head.id)?.some((n) => n.includes("the operator diagnosed it and retried it")),
    ).toBe(true);
  });

  it("posts a failed diagnosis in the Boros Head chat, since the card stays blocked and no event narrates it", async () => {
    const t = await blockedHeart("I could not tell what went wrong.");
    const head = t.heart.head("app");
    await t.later(0);
    expect(t.status()).toBe("blocked");
    await t.heart.eventConsumers.idle();
    expect(t.heart.narrator.list("app").filter((n) => n.card === "APP-1")).toEqual([]);
    const posted = t.heart.sessions.messages(head.id).map((m) => m.text);
    expect(posted.filter((m) => m.includes("the operator's diagnosis failed"))).toEqual([
      expect.stringMatching(/^APP-1 stays blocked for `review_exhausted`: the operator's diagnosis failed/),
    ]);
  });

  it("leaves a card whose diagnosis failed blocked, and the ladder rewrites it after its grace", async () => {
    const t = await blockedHeart("I could not tell what went wrong.");
    await t.later(0);
    expect(t.diagnoses()).toHaveLength(1);
    expect(t.status()).toBe("blocked");
    expect(
      t.logged.some((line) => line.includes("the diagnosis of app/APP-1") && line.includes("failed")),
    ).toBe(true);

    await t.later(LADDER_GRACE_MS);
    expect(t.status()).toBe("ready");
    expect(t.comments().at(-1)).toContain("Autopilot (FIX-61)");
    expect(t.heart.autopilot.store.last("app", "APP-1", "review_exhausted")?.step).toBe("rewrite");
    // Once per card and situation: the failed diagnosis is not tried again.
    expect(t.diagnoses()).toHaveLength(1);
  });

  it("narrates the ladder's rewrite retry of a blocked card and posts nothing in the Boros Head chat", async () => {
    // The ladder alone takes the card. Its two-hour grace is longer than the wait after which boros wakes the head
    // for a card that waits on a person (HEART-155), another notice than the retry's: that wait is set past it.
    const t = await blockedHeart(GOOD, false);
    t.settings.update({ detectors: { waitingOnHuman: { minutes: 24 * 60 } } });
    const head = t.heart.head("app");
    const published: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message" && m.message.sessionId === head.id) published.push(m.message.text);
    });
    await t.later(0);
    expect(t.status()).toBe("blocked");
    await t.later(LADDER_GRACE_MS);
    expect(t.status()).toBe("ready");
    expect(t.heart.autopilot.store.last("app", "APP-1", "review_exhausted")?.step).toBe("rewrite");
    await t.heart.eventConsumers.idle();

    const narrated = t.heart.narrator
      .list("app")
      .filter((n) => n.kind === "card.status_changed" && n.card === "APP-1")
      .map((n) => n.what);
    expect(narrated).toContain("card APP-1 moved from blocked to ready.");
    expect([...t.heart.sessions.messages(head.id).map((m) => m.text), ...published]).toEqual([]);
    // The head still hears of it with its next turn.
    expect(
      t.heart.headNotes
        .get(head.id)
        ?.some((n) => n.includes("the autopilot rewrote its brief and retried it")),
    ).toBe(true);
  });

  it("diagnoses nothing while the operator is off (the default): the ladder alone takes the card", async () => {
    const t = await blockedHeart(GOOD, false);
    await t.later(0);
    expect(t.diagnoses()).toHaveLength(0);
    expect(t.status()).toBe("blocked");
    expect(t.heart.blockedRetry.tried("app", "APP-1", "review_exhausted")).toBe(false);
    await t.later(LADDER_GRACE_MS);
    expect(t.status()).toBe("ready");
    expect(t.comments().at(-1)).toContain("Autopilot (FIX-61)");
  });

  it("diagnoses nothing past the operator's turn budget, and diagnoses once it has room", async () => {
    const t = await blockedHeart(GOOD);
    t.settings.update({ feast: { operator: { turnsPerHour: 1 } } });
    t.heart.operatorBudget.charge(0);
    await t.later(0);
    expect(t.diagnoses()).toHaveLength(0);
    expect(t.status()).toBe("blocked");

    await t.later(61 * 60_000);
    expect(t.diagnoses()).toHaveLength(1);
    expect(t.status()).toBe("ready");
  });

  it("keeps the ladder off a card whose diagnosis waits for the budget past the ladder's grace", async () => {
    const t = await blockedHeart(GOOD);
    t.settings.update({ feast: { operator: { tokensPerDay: 1_000 } } });
    t.heart.operatorBudget.charge(1_000, 0);
    await t.later(0);
    await t.later(LADDER_GRACE_MS + 60_000);
    await t.later(LADDER_GRACE_MS);
    expect(t.diagnoses()).toHaveLength(0);
    expect(t.status()).toBe("blocked");
    expect(t.heart.autopilot.store.last("app", "APP-1", "review_exhausted")).toBeNull();

    // The day's tokens leave the window: the operator diagnoses and retries it.
    await t.later(24 * 60 * 60_000);
    expect(t.diagnoses()).toHaveLength(1);
    expect(t.status()).toBe("ready");
    expect(t.heart.autopilot.store.last("app", "APP-1", "review_exhausted")).toBeNull();
  });

  it("records the operator's retry in the undo log, listed in the digest with undo", async () => {
    const t = await blockedHeart(GOOD);
    await t.later(0);
    expect(t.status()).toBe("ready");
    const entry = t.heart.undoLog.list("app").at(-1);
    expect(entry).toMatchObject({ action: "retry_card", card: "APP-1", undoable: true });
    expect(entry?.summary).toContain("operator's diagnosis");
    const verbs = (await t.heart.digestOf("app")).items.find((i) => i.ref === entry?.id)?.verbs;
    expect(verbs).toContain("undo");
    // The recovery is kept: a second stop for the same situation still counts, for the rewrite rung.
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("review_exhausted");
  });

  it("diagnoses nothing while blocked-card triage still owes the stop its action, nor lets the ladder rewrite it", async () => {
    const t = await blockedHeart(GOOD);
    t.db.run(
      `INSERT INTO blocked_triage (event_seq, project, card_id, cause, stop_id, action, reason, brief, step, decided_at)
       VALUES (999999, 'app', 'APP-1', 'review_exhausted', NULL, 'retry', 'triage retries it', NULL, 'decided', ?)`,
      t.heart.now().toISOString(),
    );
    await t.later(0);
    await t.later(LADDER_GRACE_MS + 60_000);
    expect(t.diagnoses()).toHaveLength(0);
    expect(t.status()).toBe("blocked");
    expect(t.heart.autopilot.store.last("app", "APP-1", "review_exhausted")).toBeNull();

    t.db.run("UPDATE blocked_triage SET step = 'done', outcome = 'skipped' WHERE event_seq = 999999");
    await t.later(0);
    expect(t.diagnoses()).toHaveLength(1);
    expect(t.status()).toBe("ready");
  });

  it("keeps the user's retry when the user retries the card while the operator's retry comment is on its way", async () => {
    const t = await blockedHeart(GOOD);
    const comment = t.backend.comment.bind(t.backend);
    Object.assign(t.backend, {
      comment: async (...args: Parameters<typeof comment>) => {
        // The operator's retry comment: the user retries the card through the real runner before it lands.
        if (args[2].includes("The operator diagnosed"))
          await t.heart.retryCard("app", "APP-1", "USER: answer F2");
        return comment(...args);
      },
    });
    await t.later(0);
    expect(t.diagnoses()).toHaveLength(1);
    expect(t.status()).toBe("ready");
    expect(t.heart.runner.retryOf("app", "APP-1")?.reason).toBe("USER: answer F2");
    expect(t.heart.undoLog.list("app").some((e) => e.action === "retry_card")).toBe(false);
    expect(t.logged.some((line) => line.includes("was dropped"))).toBe(true);
  });

  it("never diagnoses a card whose automatic retry an overlapping tick is preparing", async () => {
    const t = await blockedHeart(GOOD);
    t.heart.recovery.record("app", "APP-1", "review_exhausted", REASON, {
      kind: "retry",
      attempt: 1,
      of: 1,
      dueAt: "2026-12-19T09:00:00.000Z",
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const comment = t.backend.comment.bind(t.backend);
    Object.assign(t.backend, {
      comment: async (...args: Parameters<typeof comment>) => {
        if (args[2].includes("Automatic retry")) await held;
        return comment(...args);
      },
    });
    const retrying = t.heart.startDueRetries([t.project]);
    await until(() => t.heart.retryPreparing("app", "APP-1"));
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt ?? null).toBeNull();

    // A second tick's blocked-card pass while the retry is still being prepared.
    await t.heart.diagnosedCards(t.project);
    expect(t.diagnoses()).toHaveLength(0);
    expect(t.heart.blockedRetry.tried("app", "APP-1", "review_exhausted")).toBe(false);

    release();
    await retrying;
    expect(t.status()).toBe("ready");
    expect(t.diagnoses()).toHaveLength(0);
  });

  it("never diagnoses a blocked adoption card with no recovery record", async () => {
    const t = await blockedHeart(GOOD);
    await t.backend.createCard(
      t.project,
      Card.parse({
        ...newCard("ADOPT-1"),
        project: "app",
        createdAt: "2026-12-19T00:00:00Z",
        status: "blocked",
      }),
    );
    await t.later(0);
    expect(t.heart.blockedRetry.tried("app", "ADOPT-1", "unrecorded")).toBe(false);
    expect(t.backend.cards.get("app/ADOPT-1")?.status).toBe("blocked");
    expect(t.diagnoses().some((o) => o.instructions.includes("ADOPT-1"))).toBe(false);
  });
});

/**
 * A heart with a second runtime (`codex`) after the fake one in the `operator` row; the fake runtime plays `script`.
 * `codexAt` gives codex's session window a reading.
 */
function twoRuntimes(script: Partial<FakeScript> = {}) {
  const t = setup({ respond: () => report("done", { lessons: [] }), ...script });
  stopHeart();
  const codex = new FakeAdapter({ respond: () => "codex answer" });
  const heart = new Heart({ ...t.heart.d, adapters: { fake: t.fake, codex }, isolated: () => true });
  replaceHeart(heart);
  const now = t.settings.get();
  const first = now.routing.matrix.head.default[0] ?? "";
  t.settings.update({
    runtimes: { codex: { enabled: true } },
    ais: [
      ...now.ais,
      {
        id: "codex-astra-high",
        runtime: "codex",
        model: "astra",
        effort: "high",
        family: "openai",
        authKind: "subscription",
        capabilities: {
          toolUse: true,
          contextWindow: 200_000,
          reasoning: true,
          sandbox: true,
          web: true,
          resume: true,
        },
      },
    ],
    routing: {
      matrix: {
        operator: {
          default: [first, "codex-astra-high"],
          low: null,
          medium: null,
          high: null,
          alternateFamily: false,
        },
      },
    },
    incidents: { operator: { enabled: true } },
  });
  const codexAt = (utilization: number) =>
    heart.usage.onRateLimit("codex", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization,
      resetsAt: new Date(heart.now().getTime() + 5 * 60 * 60_000).toISOString(),
      rejected: false,
      source: "test",
    });
  return { ...t, heart, codex, first, codexAt };
}

describe("the operator's quota guard across runtimes (boros#1455)", () => {
  it("guards the runtime a session would start on when the first AI of the operator's row is cooling down", async () => {
    const t = twoRuntimes();
    // The first AI rests after an availability failure; its fallback's session window is at 95%.
    t.heart.sessions.cooldowns.rest(t.first, new Date(t.heart.now().getTime() + 60 * 60_000));
    t.codexAt(0.95);
    expect(t.heart.operatorBudget.hold({ severity: "warning" })).toContain("feast.operator.quotaGuard");
    expect(t.heart.operatorBudget.hold({ severity: "critical" })).toBeNull();
  });

  it("wakes no operator for a warning when its first runtime refuses the turn and the fallback is past the guard", async () => {
    const OPERATOR = "You are the boros operator";
    const t = twoRuntimes({
      // The first runtime's quota refuses every operator turn: the session fails over to codex at once.
      quota: (o) =>
        o.instructions.includes(OPERATOR)
          ? { resetsAt: new Date(Date.now() + 60 * 60_000).toISOString(), window: "session" }
          : undefined,
    });
    t.codexAt(0.95);
    const now = t.heart.now().toISOString();
    const signal = {
      detector: "bursts",
      key: "app",
      project: "app",
      card: null,
      severity: "warning" as const,
      summary: "bursts saw a problem in app",
      evidence: { events: [], facts: { blocked: 3 } },
      openedAt: now,
      seenAt: now,
    };
    const [change] = t.heart.incidents.follow({ raised: [signal], cleared: [] }, []);
    await t.heart.eventConsumers.idle();
    await t.heart.operator.idle();
    expect(t.codex.sessions).toEqual([]);
    expect(t.fake.sessions.filter((o) => o.instructions.includes(OPERATOR))).toEqual([]);
    expect(t.heart.operatorBudget.view().queued.map((q) => q.incident)).toEqual([change?.incident.id]);
  });
});
