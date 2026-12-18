import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, chatSays, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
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
/** An AI of the catalogue played by the fake runtime under its own model name. */
const fakeAi = (id: string, family: string, roles: Array<"fang" | "chew">) => ({
  id,
  runtime: "fake" as const,
  model: id,
  family,
  authKind: "local" as const,
  capabilities: caps,
  roles,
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

/**
 * One ready card APP-1 on a heart whose clock the test moves. `refuse` decides which turns the runtime refuses for
 * quota (with the reset it reports); `review` answers each review (default: approve).
 */
async function quotaCard(script: {
  refuse: (
    o: StartOptions,
    text: string,
  ) => { resetsAt: string | null; window?: "session" | "weekly" } | undefined;
  review?: (n: number, rescued: boolean) => string;
  /** How long each refused turn runs on the test's clock before the refusal (default: none, refused at once). */
  refusedAfterMs?: number;
}) {
  let clock = new Date(START);
  let reviews = 0;
  const t = setup(
    {
      respond: (opts, text) => {
        if (opts.level === "investigator") {
          if (text.startsWith("Verify the findings")) return "ok";
          reviews++;
          return script.review?.(reviews, t.fake.sessions.some(isRescue)) ?? approve;
        }
        return report("done", { lessons: [] });
      },
      quota: (opts, text) => {
        const refused = script.refuse(opts, text);
        if (refused) clock = new Date(clock.getTime() + (script.refusedAfterMs ?? 0));
        return refused;
      },
      writes: (opts) => ({ "src/a.ts": `${isRescue(opts) ? "rescued" : "a"}\n` }),
    },
    undefined,
    { now: () => clock },
  );
  // A long retry interval: a refused card waits for its window's reset.
  t.settings.update({ feast: { quotaRetryMinutes: 600 }, quality: { approvalRisks: [] } });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-18T00:00:00Z", status: "ready" }),
  );
  const status = () => t.backend.cards.get("app/APP-1")?.status;
  const later = async (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    await t.heart.tick();
  };
  /** The quota refusals in the event log, as recorded. */
  const refusals = () =>
    t.db
      .all<{ data: string }>("SELECT data FROM events WHERE kind = 'quota.refused' ORDER BY seq")
      .map((r) => JSON.parse(r.data) as { runtime: string; window: string; resetsAt: string | null });
  const crashes = () => t.heart.recovery.get("app", "APP-1")?.attempts.crash ?? 0;
  const sessions = (kind: string) =>
    t.db
      .all<{ id: string }>("SELECT id FROM sessions WHERE kind = ? ORDER BY started_at", kind)
      .map((r) => r.id);
  return { ...t, project, status, later, refusals, crashes, sessions, now: () => clock };
}

describe("a review refused for quota (boros#1298)", () => {
  it("continues the review on the next eligible reviewer, and the session's note names the quota and its window", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    const t = await quotaCard({
      refuse: (o, text) => (isReview(o, text) && o.model === "chew-a" ? { resetsAt: reset } : undefined),
    });
    t.settings.update({
      ais: [
        fakeAi("chew-a", "others", ["chew"]),
        fakeAi("chew-b", "others", ["chew"]),
        ...t.settings.get().ais,
      ],
    });
    const crashesBefore = t.crashes();
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.status()).toBe("done");
    const reviewers = t.fake.sessions.filter((o) => o.level === "investigator").map((o) => o.model);
    expect(reviewers.slice(0, 2)).toEqual(["chew-a", "chew-b"]);
    const [chew] = t.sessions("chew");
    expect(chew).toBeDefined();
    expect(chatSays(t.heart, chew ?? "", "refused for quota (session window, resets at")).toBe(true);
    expect(t.crashes()).toBe(crashesBefore);
  });

  it("quota-pauses the card until the reset when no reviewer is eligible, then resumes the review by itself", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    let refused = 0;
    const t = await quotaCard({
      refuse: (o, text) => (isReview(o, text) && refused++ === 0 ? { resetsAt: reset } : undefined),
    });
    const crashesBefore = t.crashes();
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.wakeups.get("app", "APP-1")?.consumedAt === null);
    expect(t.heart.wakeups.get("app", "APP-1")?.wakeAt).toBe(reset);
    expect(t.status()).not.toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).not.toBe("crash");
    await t.later(HOUR);
    expect(t.status()).not.toBe("blocked");
    await t.later(HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.crashes()).toBe(crashesBefore);
  });

  it("records one vendor-neutral quota event per refusal, with its window and reset", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    let refused = 0;
    const t = await quotaCard({
      refuse: (o, text) =>
        isReview(o, text) && refused++ === 0 ? { resetsAt: reset, window: "weekly" } : undefined,
    });
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.wakeups.get("app", "APP-1")?.consumedAt === null);
    await t.later(2 * HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.refusals()).toEqual([{ runtime: "fake", window: "weekly", resetsAt: reset }]);
  });

  it("blocks the card for quota_loop, never crash, when the review is refused again within a minute of each resume", async () => {
    // No reset known: each pause waits for the next try (feast.quotaRetryMinutes, 600 minutes here).
    // Each refused turn runs 10 s: refused within a minute of its resume, not at once (which backs off, ADR 0051).
    const t = await quotaCard({
      refuse: (o, text) => (isReview(o, text) ? { resetsAt: null } : undefined),
      refusedAfterMs: 10_000,
    });
    const crashesBefore = t.crashes();
    await t.heart.command("app", "bite", "APP-1");
    const paused = () => t.heart.wakeups.get("app", "APP-1")?.consumedAt === null;
    for (let n = 0; n < 10 && t.status() !== "blocked"; n++) {
      await until(() => paused() || t.status() === "blocked");
      if (t.status() === "blocked") break;
      await t.later(601 * MINUTE);
    }
    await t.heart.idle();
    expect(t.status()).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("quota_loop");
    expect(t.crashes()).toBe(crashesBefore);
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
          { runtime: "fake", tier: "reasoning", model: "rescue-b" },
        ],
      },
    });
    const crashesBefore = t.crashes();
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.fake.sessions.filter(isRescue).map((o) => o.model)).toEqual(["rescue-a", "rescue-b"]);
    const rescue = t.db
      .all<{ id: string }>("SELECT id FROM sessions WHERE role = 'rescue'")
      .map((r) => r.id)[0];
    expect(chatSays(t.heart, rescue ?? "", "refused for quota (session window, resets at")).toBe(true);
    expect(t.refusals()).toEqual([{ runtime: "fake", window: "session", resetsAt: reset }]);
    expect(t.crashes()).toBe(crashesBefore);
  });

  it("quota-pauses the rescue round when no AI is eligible and resumes it after the reset", async () => {
    const reset = new Date(START + 2 * HOUR).toISOString();
    let refused = 0;
    const t = await quotaCard({
      refuse: (o) => (isRescue(o) && refused++ === 0 ? { resetsAt: reset } : undefined),
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
    });
    t.settings.update({ roles: { rescue: [{ runtime: "fake", tier: "reasoning", model: "rescue-a" }] } });
    const crashesBefore = t.crashes();
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.wakeups.get("app", "APP-1")?.consumedAt === null);
    expect(t.heart.wakeups.get("app", "APP-1")?.wakeAt).toBe(reset);
    expect(t.status()).not.toBe("blocked");
    await t.later(2 * HOUR + MINUTE);
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.refusals()).toEqual([{ runtime: "fake", window: "session", resetsAt: reset }]);
    expect(t.crashes()).toBe(crashesBefore);
  });
});
