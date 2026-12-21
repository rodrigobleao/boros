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

const RESCUE = /^### Review round \d+ \(rescue\)$/m;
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
  /** The card's risk: low by default; ADR 0107's rescue level holds for medium and high (ADR 0115). */
  risk?: Card["risk"];
}) {
  let clock = new Date("2026-12-08T10:00:00.000Z");
  let reviews = 0;
  const isRescue = (o: StartOptions) => RESCUE.test(o.instructions);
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
    Card.parse({
      ...newCard("APP-1"),
      project: "app",
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
      risk: script.risk ?? "low",
    }),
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

  it("stops the card for a split, with the rounds summed up, when two rounds in a row make no progress (ADR 0107)", async () => {
    const t = await rescuing({ review: (n) => changes(`problem ${n}`) });
    await t.bite();
    expect(t.status()).toBe("blocked");
    // Round 1's fix is the fang's, round 3's the rescue AI's; each review leaves one more finding open (1, 2, 3).
    expect(t.rescues()).toHaveLength(1);
    const stop = t.stops().at(-1) ?? "";
    expect(stop).toContain("**Cause:** `review_exhausted`");
    expect(stop).toContain(
      "no progress for 2 rounds in a row (open blocking findings after each round: 1, 2, 3)",
    );
    expect(stop).toContain("after 3 rounds, the later fixes by the rescue AI fake-rescue-model");
    expect(stop).toContain("**Review round 3 (the last):**");
    await pastTriage(t.heart());
    // Triage splits instead of retrying; this replan gives no pieces, so it escalates and the digest says why.
    expect(triageRows(t.heart(), "app", "APP-1")[0]).toMatchObject({
      action: "split",
      cause: "review_exhausted",
      outcome: "escalated: the split failed",
    });
    expect(t.heart().recovery.get("app", "APP-1")?.dueAt).toBeNull();
    // The digest lists the card with the reason it stopped.
    const item = (await t.heart().digestOf("app")).items.find((i) => i.ref === "APP-1");
    expect(item?.detail ?? item?.title ?? "").toContain("no progress for 2 rounds in a row");
  });

  it("starts a retry at the rescue level the card reached, also after a restart (ADR 0107)", async () => {
    // Medium risk: a low-risk card's fang fixes a retry's first round, which always counts as progress (ADR 0115).
    const t = await rescuing({ review: (n) => changes(`problem ${n}`), risk: "medium" });
    await t.bite();
    expect(t.status()).toBe("blocked");
    await pastTriage(t.heart());
    await t.restart();
    await t.later(3_600_000);
    await t.heart().idle();
    expect(t.status()).toBe("blocked");
    expect(t.heart().recovery.get("app", "APP-1")?.dueAt).toBeNull();

    // A retry the user asks for fixes every review on the rescue AI: the fang gets no fix turn.
    const fangFixes = () =>
      t.fake.messages.filter((m) => m.text.startsWith("The review requested changes")).length;
    const fixesBefore = fangFixes();
    const rescuesBefore = t.rescues().length;
    await t.heart().retryCard("app", "APP-1", "The user retried it.");
    await t.bite();
    expect(fangFixes()).toBe(fixesBefore);
    expect(t.rescues().length).toBeGreaterThan(rescuesBefore);
    expect(new Set(t.rescues().map((r) => r.model))).toEqual(new Set([RESCUE_MODEL]));
  });

  it("retries once a card blocked by an exhausted review before the rescue round existed, and rescues it", async () => {
    const t = await rescuing({
      review: (n, rescued) => (rescued ? approve : changes(`problem ${n}`)),
      // Medium risk: a low-risk card's fang fixes a retry's first round, which always counts as progress (ADR 0115).
      risk: "medium",
    });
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
    expect(t.heart().recovery.get("app", "APP-1")?.attempts.review_exhausted).toBe(1);
    await t.bite();
    expect(t.status()).toBe("blocked");
    const rescues = t.rescues().length;
    expect(rescues).toBeGreaterThan(0);
    await pastTriage(t.heart());
    // Its next stop is not picked up again: the one retry for a card from before the rescue round was spent.
    await t.later(3_600_000);
    await t.heart().idle();
    expect(t.status()).toBe("blocked");
    expect(t.rescues()).toHaveLength(rescues);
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
        RESCUE.test(opts.instructions)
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
