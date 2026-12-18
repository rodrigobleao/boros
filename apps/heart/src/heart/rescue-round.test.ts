import { execFileSync } from "node:child_process";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import { ciLogKey } from "../pipeline/runner/support";
import type { StartOptions } from "../runtimes/types";
import { triageRows } from "./blocked-triage";

afterEach(stopHeart);

/**
 * Blocked-card triage (#1278) retries a card whose review is exhausted, with the open findings quoted: these tests are
 * about the rescue round and its stop, so they wait for triage to be done with the card's newest stop and leave the
 * retry it scheduled to run like any other.
 */
async function pastTriage(heart: Heart, card = "APP-1"): Promise<void> {
  const stop = heart.recovery.stops.list("app", card).at(-1)?.id;
  await until(() => triageRows(heart, "app", card).some((r) => r.stopId === stop && r.step === "done"));
}

const RESCUE = "### Third review round (rescue)";
const RESCUE_MODEL = "rescue-model";

/** A reviewer's verdict asking for one change with evidence (ADR 0048). */
const changes = (summary: string) =>
  `\`\`\`boros-verdict\n${JSON.stringify({
    verdict: "changes",
    findings: [{ severity: "blocking", file: "src/a.ts", summary, evidence: `src/a.ts:1 shows ${summary}` }],
  })}\n\`\`\``;

/**
 * One ready card on a heart whose rescue role is a fake AI of its own model. `review(n, rescued)` answers the n-th
 * review, knowing whether the rescue round ran; `rescue` answers the rescue session.
 */
async function rescuing(script: {
  review: (n: number, rescued: boolean) => string;
  rescue?: (text: string, turn: number) => string;
  writes?: (opts: StartOptions) => Record<string, string>;
}) {
  let clock = new Date("2026-12-08T10:00:00.000Z");
  let reviews = 0;
  const isRescue = (o: StartOptions) => o.instructions.includes(RESCUE);
  const env = setup(
    {
      respond: (opts, text, turn) => {
        if (opts.level === "investigator") {
          // The verifier's answer cannot be read: every finding goes on (ADR 0048).
          if (text.startsWith("Verify the findings")) return "ok";
          reviews++;
          return script.review(reviews, env.fake.sessions.some(isRescue));
        }
        if (isRescue(opts)) return script.rescue?.(text, turn) ?? report("done");
        return report("done");
      },
      writes: (opts) => script.writes?.(opts) ?? { "src/a.ts": `${isRescue(opts) ? "rescued" : "a"}\n` },
    },
    undefined,
    { now: () => clock },
  );
  env.settings.update({ roles: { rescue: [{ runtime: "fake", tier: "reasoning", model: RESCUE_MODEL }] } });
  const project = env.heart.projects.get("app");
  await env.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
  );
  let heart = env.heart;
  const bite = async () => {
    await heart.command("app", "bite", "APP-1");
    await heart.idle();
  };
  const later = async (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    await heart.tick();
  };
  const restart = async () => {
    heart.stop();
    heart = new Heart({
      paths: env.paths,
      db: env.db,
      settings: env.settings,
      backend: env.backend,
      adapters: { fake: env.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      agentTempDirs: [],
      quotaMarginMs: 0,
      now: () => clock,
    });
    replaceHeart(heart);
    await heart.recover();
    await heart.idle();
  };
  const status = () => env.backend.cards.get("app/APP-1")?.status;
  /** Block the card behind the heart's back, as an older heart left it. */
  const block = async () => {
    const card = env.backend.cards.get("app/APP-1");
    if (!card) throw new Error("no card");
    await env.backend.updateCard(project, { ...card, status: "blocked" });
  };
  const stops = () =>
    env.backend.comments
      .filter((c) => c.card === "APP-1" && c.body.startsWith("### boros stopped this card"))
      .map((c) => c.body);
  const rescues = () => env.fake.sessions.filter(isRescue);
  return {
    ...env,
    project,
    bite,
    later,
    restart,
    status,
    block,
    stops,
    rescues,
    heart: () => heart,
    reviews: () => reviews,
  };
}

describe("the rescue round (HEART-112)", () => {
  it("gives an exhausted review one third round by the rescue AI, briefed with both reviews, then merges on approval", async () => {
    const t = await rescuing({
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
    });
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.rescues()).toHaveLength(1);
    const rescue = t.rescues()[0];
    expect(rescue?.model).toBe(RESCUE_MODEL);
    expect(rescue?.level).toBe("executor");
    const brief = rescue?.instructions ?? "";
    expect(brief).toContain("**Review round 1 requested:**");
    expect(brief).toContain("problem 1");
    expect(brief).toContain("**Review round 2 requested:**");
    expect(brief).toContain("Evidence: src/a.ts:1 shows problem 2");
    // Two reviews by the fang's rounds, then the normal review of the rescue round's work.
    expect(t.reviews()).toBe(3);
    expect(t.backend.prs[0]?.merged).toBe(true);
  });

  it("blocks the card for the digest when the third round fails, summing up the three rounds", async () => {
    const t = await rescuing({ review: (n) => changes(`problem ${n}`) });
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.rescues()).toHaveLength(1);
    expect(t.reviews()).toBe(3);
    const stop = t.stops().at(-1) ?? "";
    expect(stop).toContain("**Cause:** `review_exhausted`");
    expect(stop).toContain("after 3 rounds, the last by the rescue AI");
    expect(stop).toContain("**Review round 3 (after the rescue round):**");
    expect(stop).toContain("No automatic retry");
    await pastTriage(t.heart());
    expect(triageRows(t.heart(), "app", "APP-1")[0]).toMatchObject({
      action: "retry",
      cause: "review_exhausted",
    });
    // Triage's retry is scheduled, not taken back, and a card waiting for it stays out of the digest.
    expect(t.heart().recovery.get("app", "APP-1")?.dueAt).not.toBeNull();
    // Once its retries are spent (each run reviews again, never rescuing a second time) the digest sums up the rounds.
    for (let i = 0; i < 6 && t.heart().recovery.get("app", "APP-1")?.dueAt; i++) {
      await t.later(3_600_000);
      await t.bite();
      await pastTriage(t.heart());
    }
    expect(t.heart().recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(t.rescues()).toHaveLength(1);
    const item = (await t.heart().digestOf("app")).items.find((i) => i.ref === "APP-1");
    expect(item?.detail ?? item?.title ?? "").toContain("round 1 asked 1 change, round 2 asked 1 change");
  });

  it("never runs a fourth round, also after a restart", async () => {
    const t = await rescuing({ review: (n) => changes(`problem ${n}`) });
    await t.bite();
    expect(t.status()).toBe("blocked");
    await pastTriage(t.heart());
    await t.restart();
    await t.later(3_600_000);
    await t.heart().idle();
    expect(t.status()).toBe("blocked");
    expect(t.heart().recovery.get("app", "APP-1")?.dueAt).toBeNull();

    // Even a retry the user asks for runs the fang's rounds only.
    await t.heart().retryCard("app", "APP-1", "The user retried it.");
    await t.bite();
    expect(t.rescues()).toHaveLength(1);
    expect(t.status()).toBe("blocked");
  });

  it("retries once a card blocked by an exhausted review before the rescue round existed, and rescues it", async () => {
    const t = await rescuing({ review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)) });
    // As an older heart left it: blocked for review_exhausted, sent to the digest, no rescue round spent.
    await t.block();
    t.heart().recovery.record(
      "app",
      "APP-1",
      "review_exhausted",
      "Review still requests changes after 2 rounds",
      {
        kind: "digest",
        why: "cause review_exhausted has no automatic retry",
      },
    );
    await t.later(0);
    expect(t.status()).toBe("ready");
    await t.bite();
    expect(t.rescues()).toHaveLength(1);
    expect(t.rescues()[0]?.instructions).toContain("Review still requests changes after 2 rounds");
    // The retried run's first review requested changes: the rescue round followed at once.
    expect(t.reviews()).toBe(2);
    expect(t.status()).toBe("done");
  });

  it("retries such a card only once", async () => {
    const t = await rescuing({ review: (n) => changes(`problem ${n}`) });
    await t.block();
    t.heart().recovery.record("app", "APP-1", "review_exhausted", "Review still requests changes", {
      kind: "digest",
      why: "cause review_exhausted has no automatic retry",
    });
    await t.later(0);
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.rescues()).toHaveLength(1);
    await pastTriage(t.heart());
    // Triage's retry brings the card back to Ready; its run reviews again but the rescue round stays spent.
    await t.later(3_600_000);
    expect(t.status()).toBe("ready");
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.rescues()).toHaveLength(1);
  });

  it("lets the rescue round widen the write scope through the usual widening rules", async () => {
    const t = await rescuing({
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
      rescue: (_text, turn) =>
        turn === 0
          ? report("needs_decision", {
              question: "The fix belongs in lib/retry.ts. May I change it?",
              scope: ["lib/retry.ts"],
            })
          : report("done"),
      writes: (opts): Record<string, string> =>
        opts.instructions.includes(RESCUE)
          ? { "src/a.ts": "rescued\n", "lib/retry.ts": "export const x = 1;\n" }
          : { "src/a.ts": "a\n" },
    });
    await t.bite();
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toContain("lib/retry.ts");
    expect(t.stops()).toEqual([]);
    expect(t.status()).toBe("done");
  });

  it("starts the rescue in a clean session that resumes nothing, with branch and PR in its brief", async () => {
    const t = await rescuing({
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
    });
    await t.bite();
    const rescue = t.rescues()[0];
    expect(rescue?.resume).toBeUndefined();
    expect(rescue?.instructions).toContain("**Branch:**");
    expect(rescue?.instructions).toContain("**Pull request:** #");
  });

  it("lands the rescue's commits on the card's existing pull request", async () => {
    const t = await rescuing({
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
    });
    const repo = t.project.repos[0]?.path ?? "";
    let tip = "";
    let subject = "";
    const merge = t.backend.merge.bind(t.backend);
    t.backend.merge = async (project, card, pr) => {
      const branch = t.backend.prs.find((p) => p.number === pr)?.branch ?? "";
      tip = execFileSync("git", ["-C", repo, "show", `${branch}:src/a.ts`]).toString();
      subject = execFileSync("git", ["-C", repo, "log", "-1", "--format=%s", branch]).toString();
      return merge(project, card, pr);
    };
    await t.bite();
    expect(t.backend.prs).toHaveLength(1);
    expect(tip).toBe("rescued\n");
    expect(subject).toContain("rescue round");
  });

  it("gives the rescue session the card's saved CI failure log", async () => {
    const t = await rescuing({
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
    });
    t.db.kvSet(ciLogKey("app", "APP-1"), "### Failing CI log\n\nlint failed in src/a.ts");
    await t.bite();
    expect(t.rescues()[0]?.instructions).toContain("lint failed in src/a.ts");
  });
});
