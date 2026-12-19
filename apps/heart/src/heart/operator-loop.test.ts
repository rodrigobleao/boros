import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart } from "../../test/heart-setup";
import { LADDER_GRACE_MS } from "../autopilot/ladder";
import { Heart } from "../heart";
import { INSTRUCTION_FENCE } from "../operator/blocked-retry";
import { FakeAdapter } from "../runtimes/fake";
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

describe("the operator's quota guard across runtimes (boros#1455)", () => {
  it("guards the runtime a session would start on when the first AI of the operator's row is cooling down", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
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
    // The first AI rests after an availability failure; its fallback's session window is at 95%.
    heart.sessions.cooldowns.rest(first, new Date(heart.now().getTime() + 60 * 60_000));
    heart.usage.onRateLimit("codex", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 0.95,
      resetsAt: new Date(heart.now().getTime() + 5 * 60 * 60_000).toISOString(),
      rejected: false,
      source: "test",
    });
    expect(heart.operatorBudget.hold({ severity: "warning" })).toContain("feast.operator.quotaGuard");
    expect(heart.operatorBudget.hold({ severity: "critical" })).toBeNull();
  });
});
