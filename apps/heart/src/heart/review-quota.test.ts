import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  chatSays,
  newCard,
  replaceHeart,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import { Heart } from "../heart";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-18T10:00:00.000Z");
const RESCUE = "### Third review round (rescue)";

const caps = {
  toolUse: true,
  contextWindow: 200_000,
  reasoning: true,
  sandbox: true,
  web: true,
  resume: true,
};
/** An AI of the catalogue played by a fake runtime (the `fake` one, or one registered under `codex`). */
const fakeAi = (id: string, family: string, runtime: "fake" | "codex" = "fake") => ({
  id,
  runtime,
  model: id,
  family,
  authKind: "local" as const,
  capabilities: caps,
  roles: ["chew" as const],
  riskCeiling: "high" as const,
});

/** A reviewer's verdict asking for one change with evidence (ADR 0048). */
const changes = (summary: string) =>
  `\`\`\`boros-verdict\n${JSON.stringify({
    verdict: "changes",
    findings: [{ severity: "blocking", file: "src/a.ts", summary, evidence: `src/a.ts:1 shows ${summary}` }],
  })}\n\`\`\``;

const isReview = (o: StartOptions, text: string) =>
  o.level === "investigator" && !o.instructions.includes("You are the boros review verifier") && !!text;
const isRescue = (o: StartOptions) => o.instructions.includes(RESCUE);

type Refusal = { resetsAt: string | null; window?: "session" | "weekly"; replay?: boolean };

/** What the card's crash attempts look like: the recovery counter and the retained crash history. */
interface Crashes {
  counter: number;
  stops: number;
  attempts: number;
}

/**
 * One ready card APP-1 on a heart whose clock the test moves, with a second fake runtime registered under `codex`.
 * `refuse` decides which turns either runtime refuses for quota; `review` answers each review, told whether a rescue
 * session has answered a turn. The card carries one earlier crash attempt, so its counter is not zero to begin with.
 */
async function quotaCard(script: {
  refuse: (o: StartOptions, text: string) => Refusal | undefined;
  review?: (n: number, rescued: boolean) => string;
  /** How long each refused turn runs on the test's clock before the refusal (default: none, refused at once). */
  refusedAfterMs?: number;
}) {
  let clock = new Date(START);
  let reviews = 0;
  let rescued = false;
  /** The crash attempts as each review turn saw them (read while the card is still running). */
  const atReviews: Crashes[] = [];
  const fakeScript: FakeScript = {
    respond: (opts, text) => {
      if (opts.level === "investigator") {
        if (text.startsWith("Verify the findings")) return "ok";
        reviews++;
        atReviews.push(crashes());
        return script.review?.(reviews, rescued) ?? approve;
      }
      if (isRescue(opts)) rescued = true;
      return report("done", { lessons: [] });
    },
    quota: (opts, text) => {
      const refused = script.refuse(opts, text);
      if (refused) clock = new Date(clock.getTime() + (script.refusedAfterMs ?? 0));
      return refused;
    },
    writes: (opts) => ({ "src/a.ts": `${isRescue(opts) ? "rescued" : "a"}\n` }),
  };
  const t = setup(fakeScript, undefined, { now: () => clock });
  const codex = new FakeAdapter(fakeScript);
  stopHeart();
  const heart = new Heart({ ...t.heart.d, adapters: { fake: t.fake, codex }, isolated: () => true });
  replaceHeart(heart);
  // A long retry interval: a refused card waits for its window's reset.
  t.settings.update({
    runtimes: { codex: { enabled: true } },
    feast: { quotaRetryMinutes: 600 },
    quality: { approvalRisks: [] },
  });
  const project = heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-18T00:00:00Z", status: "ready" }),
  );
  // One earlier crash, its retry already taken: the counter stands at 1.
  heart.recovery.record(
    "app",
    "APP-1",
    "crash",
    "an earlier crash",
    heart.recovery.plan("app", "APP-1", "crash"),
  );
  heart.recovery.clearPending("app", "APP-1");
  const status = () => t.backend.cards.get("app/APP-1")?.status;
  const later = async (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    await heart.tick();
  };
  /** The quota refusals in the event log, as recorded. */
  const refusals = () =>
    t.db
      .all<{ data: string }>("SELECT data FROM events WHERE kind = 'quota.refused' ORDER BY seq")
      .map((r) => JSON.parse(r.data) as { runtime: string; window: string; resetsAt: string | null });
  function crashes(): Crashes {
    const count = (sql: string) => t.db.get<{ n: number }>(sql)?.n ?? 0;
    return {
      counter: heart.recovery.get("app", "APP-1")?.attempts.crash ?? 0,
      stops: count("SELECT COUNT(*) AS n FROM card_stops WHERE card_id = 'APP-1' AND cause = 'crash'"),
      attempts: count(
        "SELECT COUNT(*) AS n FROM card_attempts WHERE card_id = 'APP-1' AND outcome = 'crash'",
      ),
    };
  }
  const sessions = (where: string) =>
    t.db.all<{ id: string }>(`SELECT id FROM sessions WHERE ${where} ORDER BY started_at`).map((r) => r.id);
  const paused = () => heart.wakeups.get("app", "APP-1")?.consumedAt === null;
  const bite = () => heart.command("app", "bite", "APP-1");
  const models = (o: (s: StartOptions) => boolean) => [
    ...t.fake.sessions.filter(o).map((s) => s.model),
    ...codex.sessions.filter(o).map((s) => s.model),
  ];
  return {
    ...t,
    heart,
    codex,
    project,
    status,
    later,
    refusals,
    crashes,
    atReviews,
    sessions,
    paused,
    bite,
    models,
    now: () => clock,
  };
}

const BEFORE: Crashes = { counter: 1, stops: 1, attempts: 0 };

describe("a review refused for quota (boros#1298)", () => {
  it("continues the review on the next eligible reviewer, and the session's note names the quota and its window", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    const t = await quotaCard({
      refuse: (o, text) => (isReview(o, text) && o.model === "chew-a" ? { resetsAt: reset } : undefined),
    });
    t.settings.update({
      ais: [fakeAi("chew-a", "others"), fakeAi("chew-b", "others", "codex"), ...t.settings.get().ais],
    });
    expect(t.crashes()).toEqual(BEFORE);
    await t.bite();
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.fake.sessions.filter((o) => o.level === "investigator")[0]?.model).toBe("chew-a");
    expect(t.codex.sessions.filter((o) => o.level === "investigator")[0]?.model).toBe("chew-b");
    const [chew] = t.sessions("kind = 'chew'");
    expect(chatSays(t.heart, chew ?? "", "refused for quota (session window, resets at")).toBe(true);
    // Read by the fallback reviewer's turn, before the card completed and its recovery was dropped.
    expect(t.atReviews[0]).toEqual(BEFORE);
    expect(t.crashes()).toMatchObject({ stops: BEFORE.stops, attempts: BEFORE.attempts });
  });

  it("never falls back to a reviewer whose runtime's quota reading shows a used-up window", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    let refused = 0;
    const t = await quotaCard({
      refuse: (o, text) =>
        isReview(o, text) && o.model === "chew-a" && refused++ === 0 ? { resetsAt: reset } : undefined,
    });
    // chew-b runs on the runtime that just refused: its window is used up too.
    t.settings.update({
      ais: [fakeAi("chew-a", "others"), fakeAi("chew-b", "others"), ...t.settings.get().ais],
    });
    await t.bite();
    await until(t.paused);
    expect(t.models((o) => o.level === "investigator")).not.toContain("chew-b");
    await t.later(2 * HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("done");
  });

  it("quota-pauses the card until the reset when no reviewer is eligible, then resumes the review by itself", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    let refused = 0;
    const t = await quotaCard({
      refuse: (o, text) => (isReview(o, text) && refused++ === 0 ? { resetsAt: reset } : undefined),
    });
    await t.bite();
    await until(t.paused);
    expect(t.heart.wakeups.get("app", "APP-1")?.wakeAt).toBe(reset);
    expect(t.status()).not.toBe("blocked");
    expect(t.crashes()).toEqual(BEFORE);
    await t.later(HOUR);
    expect(t.status()).not.toBe("blocked");
    await t.later(HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("done");
    // The resumed review saw the counter as it was before the refusal; the history holds no new crash.
    expect(t.atReviews).toEqual([BEFORE]);
    expect(t.crashes()).toMatchObject({ stops: BEFORE.stops, attempts: BEFORE.attempts });
  });

  it("records one vendor-neutral quota event per refusal, with its window and reset, even when the runtime replays it", async () => {
    const first = new Date(START + 2 * HOUR).toISOString();
    const second = new Date(START + 5 * HOUR).toISOString();
    let refused = 0;
    const t = await quotaCard({
      refuse: (o, text) => {
        if (!isReview(o, text)) return undefined;
        refused++;
        if (refused === 1) return { resetsAt: first, window: "weekly", replay: true };
        if (refused === 2) return { resetsAt: second, window: "session" };
        return undefined;
      },
    });
    await t.bite();
    await until(t.paused);
    expect(t.refusals()).toEqual([{ runtime: "fake", window: "weekly", resetsAt: first }]);
    await t.later(2 * HOUR + MINUTE);
    await until(() => refused === 2 && t.paused());
    await t.later(3 * HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.refusals()).toEqual([
      { runtime: "fake", window: "weekly", resetsAt: first },
      { runtime: "fake", window: "session", resetsAt: second },
    ]);
  });

  it("blocks the card for quota_loop, never crash, when the review is refused again within a minute of each resume", async () => {
    // No reset known: each pause waits for the next try (feast.quotaRetryMinutes, 600 minutes here). Each refused turn
    // runs 10 s: refused within a minute of its resume, not at once (which backs off instead, ADR 0051).
    const t = await quotaCard({
      refuse: (o, text) => (isReview(o, text) ? { resetsAt: null } : undefined),
      refusedAfterMs: 10_000,
    });
    await t.bite();
    for (let n = 0; n < 10 && t.status() !== "blocked"; n++) {
      await until(() => t.paused() || t.status() === "blocked");
      if (t.status() === "blocked") break;
      await t.later(601 * MINUTE);
    }
    await t.heart.idle();
    expect(t.status()).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("quota_loop");
    expect(t.crashes()).toEqual(BEFORE);
  });

  it("plans the quota_loop retry from the reset of the window that refused last", async () => {
    let refused = 0;
    let weeklyReset = "";
    // Three session refusals with no known reset, then the last one on the weekly window, 20 hours from then.
    const t = await quotaCard({
      refuse: (o, text) => {
        if (!isReview(o, text)) return undefined;
        refused++;
        if (refused < 4) return { resetsAt: null };
        weeklyReset = new Date(t.now().getTime() + 10_000 + 20 * HOUR).toISOString();
        return { resetsAt: weeklyReset, window: "weekly" };
      },
      refusedAfterMs: 10_000,
    });
    await t.bite();
    for (let n = 0; n < 10 && t.status() !== "blocked"; n++) {
      await until(() => t.paused() || t.status() === "blocked");
      if (t.status() === "blocked") break;
      await t.later(601 * MINUTE);
    }
    await t.heart.idle();
    expect(refused).toBe(4);
    const stop = t.heart.recovery.get("app", "APP-1");
    expect(stop?.cause).toBe("quota_loop");
    expect(stop?.dueAt).toBe(new Date(Date.parse(weeklyReset) + MINUTE).toISOString());
  });
});

describe("a rescue round refused for quota (boros#1298)", () => {
  it("continues the rescue on the next eligible AI with the quota note and one quota event", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    const t = await quotaCard({
      refuse: (o) => (isRescue(o) && o.model === "rescue-a" ? { resetsAt: reset } : undefined),
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
    });
    t.settings.update({
      roles: {
        rescue: [
          { runtime: "fake", tier: "reasoning", model: "rescue-a" },
          { runtime: "codex", tier: "reasoning", model: "rescue-b" },
        ],
      },
    });
    await t.bite();
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.models(isRescue)).toEqual(["rescue-a", "rescue-b"]);
    const [rescue] = t.sessions("role = 'rescue'");
    expect(chatSays(t.heart, rescue ?? "", "refused for quota (session window, resets at")).toBe(true);
    expect(t.refusals()).toEqual([{ runtime: "fake", window: "session", resetsAt: reset }]);
    expect(t.atReviews.at(-1)).toEqual(BEFORE);
  });

  it("quota-pauses the rescue round when no AI is eligible and resumes it after the reset", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    let refused = 0;
    const t = await quotaCard({
      refuse: (o) => (isRescue(o) && refused++ === 0 ? { resetsAt: reset } : undefined),
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
    });
    t.settings.update({ roles: { rescue: [{ runtime: "fake", tier: "reasoning", model: "rescue-a" }] } });
    await t.bite();
    await until(t.paused);
    expect(t.heart.wakeups.get("app", "APP-1")?.wakeAt).toBe(reset);
    expect(t.status()).not.toBe("blocked");
    expect(t.crashes()).toEqual(BEFORE);
    await t.later(2 * HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.refusals()).toEqual([{ runtime: "fake", window: "session", resetsAt: reset }]);
    expect(t.atReviews.at(-1)).toEqual(BEFORE);
  });

  it("keeps the rescue round for the card's next run when a reset more than a day away parks it", async () => {
    const reset = new Date(START + 30 * HOUR).toISOString();
    let refused = 0;
    const t = await quotaCard({
      refuse: (o) => (isRescue(o) && refused++ === 0 ? { resetsAt: reset } : undefined),
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
    });
    t.settings.update({ roles: { rescue: [{ runtime: "fake", tier: "reasoning", model: "rescue-a" }] } });
    await t.bite();
    await t.heart.idle();
    expect(refused).toBe(1);
    expect(t.status()).toBe("ready");
    expect(t.heart.wakeups.get("app", "APP-1")).toMatchObject({ parked: true, wakeAt: reset });
    expect(t.heart.recovery.rescueUsed("app", "APP-1")).toBe(false);
    await t.later(30 * HOUR);
    await t.heart.idle();
    expect(t.status()).toBe("done");
    // The refused round did no work; the next run's rescue round did, and its review approved it.
    expect(t.models(isRescue)).toEqual(["rescue-a", "rescue-a"]);
    expect(t.crashes()).toMatchObject({ stops: BEFORE.stops, attempts: BEFORE.attempts });
  });
});
