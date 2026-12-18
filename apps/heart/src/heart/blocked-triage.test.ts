import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import type { BlockCause, RecoveryPlan } from "../pipeline/recovery";
import { readSplit, splitKey } from "../pipeline/replan";
import { ReviewLedger, type TrackedFinding } from "../pipeline/review";
import type { FakeScript } from "../runtimes/fake";
import { classify, TRIAGE_CONSUMER, triageBackoffMs, triageRows } from "./blocked-triage";

afterEach(stopHeart);

type Env = ReturnType<typeof setup>;

/** The #1243 scenario: the one finding the review kept open. */
const FINDING: TrackedFinding = {
  id: 1,
  state: "open",
  summary: "The retry path never checks the lease before it moves the card",
  file: "src/retry.ts",
  line: "42",
  evidence: "src/retry.ts:42 setCardStatus(project, card, 'ready') without a lease check",
  openedRound: 1,
  updatedRound: 3,
};
const DIGEST: RecoveryPlan = { kind: "digest", why: "cause review_exhausted has no automatic retry" };
/** The card's pull request, as the runner saves it. */
const pr = (n: number, id = "APP-1") =>
  JSON.stringify({ branch: `feat/${id.toLowerCase()}`, number: n, url: `https://example.test/pull/${n}` });
const RETRY: RecoveryPlan = { kind: "retry", attempt: 1, of: 1, dueAt: "2026-12-08T00:00:00.000Z" };
/** A card too wide for one run, and the two pieces its replan session answers with. */
const WIDE = ["src/a/**", "src/b/**", "src/c/**", "src/d/**"];
const PARTS = [
  { title: "Part one", acceptance: ["one works"], writeScope: ["src/a/**", "src/b/**"] },
  { title: "Part two", acceptance: ["two works"], writeScope: ["src/c/**", "src/d/**"] },
];
const TEST_FILE = "apps/heart/src/routing/plain.test.ts";

/** A heart whose replan sessions answer with `pieces`, and which records the `from` of every retry it prepares. */
function heartWith(pieces: unknown[] = [], script?: FakeScript) {
  let clock = new Date("2026-12-10T10:00:00.000Z");
  const t = setup(
    script ?? {
      respond: (opts) => {
        if (opts.instructions.includes("You are the boros replanner"))
          return `\`\`\`boros-replan\n${JSON.stringify({ pieces })}\n\`\`\``;
        return report("done");
      },
    },
    undefined,
    { now: () => clock },
  );
  const notes: string[] = [];
  t.heart.noteForHead = (_project, note) => {
    notes.push(note);
  };
  const froms: string[] = [];
  const prepare = t.heart.runner.prepareRetry.bind(t.heart.runner);
  t.heart.runner.prepareRetry = (...args: Parameters<typeof prepare>) => {
    froms.push(args[3] ?? "branch");
    return prepare(...args);
  };
  let closed = 0;
  const close = t.backend.closePullRequests.bind(t.backend);
  t.backend.closePullRequests = (...args: Parameters<typeof close>) => {
    closed++;
    return close(...args);
  };
  const project = t.heart.projects.get("app");
  /** Move the clock and start the retries that are due, as the tick does (ADR 0040). */
  const later = async (ms: number, h: Heart = t.heart) => {
    clock = new Date(clock.getTime() + ms);
    await h.startDueRetries([project]);
  };
  return { ...t, project, notes, froms, closed: () => closed, later };
}

type T = ReturnType<typeof heartWith>;

async function addCard(t: T, id = "APP-1", extra: Partial<Card> = {}): Promise<Card> {
  const card = Card.parse({
    ...newCard(id, extra),
    project: "app",
    createdAt: "2026-12-08T00:00:00Z",
    status: "ready",
  });
  await t.backend.createCard(t.project, card);
  await t.heart.boardCards(t.project);
  return card;
}

/** Stop the card as the runner does: its stop and plan first (ADR 0040), then the blocked status. */
async function block(t: T, id: string, cause: BlockCause, reason: string, plan: RecoveryPlan = DIGEST) {
  t.heart.recovery.record("app", id, cause, reason, plan);
  const card = t.heart.cachedCard("app", id);
  if (!card) throw new Error(`${id} is not cached`);
  await t.heart.setCardStatus(t.project, card, "blocked");
}

/** Wait until triage is done with every blocked occurrence of the card it decided. */
async function triaged(t: { heart: Heart }, id = "APP-1", n = 1) {
  await until(() => triageRows(t.heart, "app", id).filter((r) => r.step === "done").length >= n);
  await t.heart.eventConsumers.idle();
}

const status = (t: Env, id = "APP-1") => t.heart.cachedCard("app", id)?.status;
const retryComments = (t: Env) =>
  t.backend.comments.filter((c) => c.body.startsWith("### boros retries this card"));
const escalations = (t: Env) =>
  t.backend.comments.filter((c) => c.body.startsWith("### boros needs one decision"));
const triageNotes = (t: Env) =>
  t.db.all<{ title: string; detail: string }>(
    "SELECT title, detail FROM digest_items WHERE ref LIKE 'blocked-triage:%' ORDER BY rowid",
  );

/** APP-1 stopped for review_exhausted after its rescue round, with one finding still open on its pull request. */
async function exhaustedReview(t: T) {
  await addCard(t);
  t.heart.recovery.spendRescue("app", "APP-1");
  t.db.kvSet("pr:app/APP-1", pr(7, "APP-1"));
  new ReviewLedger(t.db).save({ project: "app", card: "APP-1", pr: 7 }, [FINDING]);
  await block(t, "APP-1", "review_exhausted", "Review still requests changes after the rescue round");
}

describe("blocked-card triage", () => {
  it("retries a review_exhausted card on its branch with its open finding quoted, and audits it", async () => {
    const t = heartWith();
    await exhaustedReview(t);
    await triaged(t);

    // Scheduled after its backoff, through the card's automatic retry: the digest says what and why at once.
    const [row] = triageRows(t.heart, "app", "APP-1");
    expect(row).toMatchObject({ action: "retry", cause: "review_exhausted", outcome: "scheduled" });
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBe(
      new Date(Date.parse("2026-12-10T10:00:00.000Z") + triageBackoffMs(0)).toISOString(),
    );
    const notes = triageNotes(t);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.title).toContain("triage retries it on its branch");
    expect(notes[0]?.detail).toContain("1 open review finding");
    expect(notes[0]?.detail).toContain(FINDING.summary);

    await t.later(triageBackoffMs(0));
    expect(status(t)).toBe("ready");
    const comment = retryComments(t).at(-1)?.body ?? "";
    expect(comment).toContain(FINDING.summary);
    expect(comment).toContain("[F1]");
    expect(t.froms).toEqual(["branch"]);
  });

  it("takes exactly one action when the same blocked event is replayed", async () => {
    const t = heartWith();
    await exhaustedReview(t);
    await triaged(t);
    t.heart.eventConsumers.rewind(TRIAGE_CONSUMER);
    await t.heart.eventConsumers.idle();
    t.heart.eventConsumers.rewind(TRIAGE_CONSUMER);
    await t.heart.eventConsumers.idle();
    await t.later(triageBackoffMs(0));

    expect(triageRows(t.heart, "app", "APP-1")).toHaveLength(1);
    expect(retryComments(t)).toHaveLength(1);
    expect(triageNotes(t)).toHaveLength(1);
  });

  it("takes exactly one action when the heart restarts between consuming the event and acting on it", async () => {
    const t = heartWith();
    // The first heart dies after deciding, before acting: its read of the cards never returns.
    const read = t.heart.cards.bind(t.heart);
    t.heart.cards = (p) =>
      t.heart.cachedCard("app", "APP-1")?.status === "blocked" ? new Promise(() => {}) : read(p);
    await exhaustedReview(t);
    await until(() => triageRows(t.heart, "app", "APP-1").length === 1);
    expect(triageRows(t.heart, "app", "APP-1")[0]?.step).toBe("decided");
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();

    stopHeart();
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);
    await h.cards(t.project);
    await triaged({ heart: h });
    await t.later(triageBackoffMs(0), h);

    // The same event delivered once more to the restarted heart changes nothing.
    h.eventConsumers.rewind(TRIAGE_CONSUMER);
    await h.eventConsumers.idle();

    expect(h.cachedCard("app", "APP-1")?.status).toBe("ready");
    expect(retryComments(t)).toHaveLength(1);
    expect(triageRows(h, "app", "APP-1")).toHaveLength(1);
    expect(triageNotes(t)).toHaveLength(1);
  });

  it("defers a cause it does not retry, leaving ADR 0040's plan as it is", async () => {
    const t = heartWith();
    await addCard(t);
    await block(t, "APP-1", "ci_failed", "CI still fails after 3 fix attempts");
    await triaged(t);

    expect(triageRows(t.heart, "app", "APP-1")[0]).toMatchObject({ action: "defer", outcome: "deferred" });
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(triageNotes(t)).toHaveLength(0);
  });

  it("escalates once, naming the cause, the attempts and the options, after the per-card retry bound", async () => {
    const t = heartWith();
    await exhaustedReview(t);
    await triaged(t, "APP-1", 1);
    await t.later(triageBackoffMs(0));
    await block(t, "APP-1", "review_exhausted", "Review still requests changes after 2 rounds");
    await triaged(t, "APP-1", 2);
    await t.later(triageBackoffMs(1));
    expect(retryComments(t)).toHaveLength(2);
    expect(status(t)).toBe("ready");

    // A third stop for the same cause: past the bound.
    await block(t, "APP-1", "review_exhausted", "Review still requests changes after 2 rounds");
    await triaged(t, "APP-1", 3);
    await t.later(60 * 60_000);
    expect(status(t)).toBe("blocked");
    expect(retryComments(t)).toHaveLength(2);
    const asked = escalations(t);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.body).toContain("`review_exhausted`");
    expect(asked[0]?.body).toContain("Attempts: 2 triage retries");
    expect(asked[0]?.body).toContain(
      "Options: retry the card on its branch, split it into smaller cards, or cancel it",
    );
    const needs = () => t.heart.notifier.list().filter((n) => n.event === "card.needs_decision");
    expect(needs()).toHaveLength(1);

    // Blocked once more for the same cause: no retry and no second escalation.
    await t.heart.setCardStatus(t.project, t.heart.cachedCard("app", "APP-1") ?? FAIL(), "ready");
    await block(t, "APP-1", "review_exhausted", "Review still requests changes after 2 rounds");
    await triaged(t, "APP-1", 4);
    await t.later(60 * 60_000);
    expect(retryComments(t)).toHaveLength(2);
    expect(escalations(t)).toHaveLength(1);
    expect(needs()).toHaveLength(1);
    expect(triageRows(t.heart, "app", "APP-1").map((r) => r.action)).toEqual([
      "retry",
      "retry",
      "escalate",
      "defer",
    ]);
  });

  it("splits a card whose stop shows its scope is too wide instead of retrying it", async () => {
    const t = heartWith([
      { title: "Part one", acceptance: ["one works"], writeScope: ["src/a/**", "src/b/**"] },
      { title: "Part two", acceptance: ["two works"], writeScope: ["src/c/**", "src/d/**"] },
    ]);
    await addCard(t, "APP-1", { writeScope: ["src/a/**", "src/b/**", "src/c/**", "src/d/**"] });
    await block(
      t,
      "APP-1",
      "fang_blocked",
      "APP-1's write scope has 4 entries, above scheduler.scopeCap (3): split it into cards of at most 3 entries each, chained by dependsOn",
    );
    await triaged(t);

    const [row] = triageRows(t.heart, "app", "APP-1");
    expect(row).toMatchObject({ action: "replan", outcome: "replanned" });
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope).toEqual(["src/a/**", "src/b/**"]);
    const pieces = [...t.backend.cards.values()].filter((c) => c.title === "Part two");
    expect(pieces).toHaveLength(1);
    expect(pieces[0]?.dependsOn).toEqual(["APP-1"]);
    expect(status(t)).toBe("ready");
    // No retry brief of the stop: the card continues as the first piece.
    expect(retryComments(t).every((c) => c.body.includes("split this card"))).toBe(true);
  });

  it("splits a too-wide card that is itself a piece of an earlier split", async () => {
    const t = heartWith(PARTS);
    await addCard(t, "APP-1", { writeScope: WIDE });
    // An earlier replan split APP-9 into APP-1 and APP-7: APP-1 keeps that split's record for good.
    const earlier = { from: "APP-9", siblings: [{ id: "APP-7", writeScope: ["src/z/**"] }] };
    t.db.kvSet(splitKey("app", "APP-1"), JSON.stringify(earlier));
    await block(t, "APP-1", "attempt_cap", "The run reached the attempt cap twice");
    await triaged(t);

    expect(triageRows(t.heart, "app", "APP-1")[0]).toMatchObject({ action: "replan", outcome: "replanned" });
    // Split now, not put back in Ready as it was.
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope).toEqual(["src/a/**", "src/b/**"]);
    const pieces = [...t.backend.cards.values()].filter((c) => c.title === "Part two");
    expect(pieces).toHaveLength(1);
    expect(pieces[0]?.dependsOn).toEqual(["APP-1"]);
    expect(status(t)).toBe("ready");
    expect(readSplit(t.db, "app", "APP-1")?.siblings.map((s) => s.id)).toEqual(["APP-7", pieces[0]?.id]);
  });

  it("splits a card once when the heart restarts after the replan saved its pieces", async () => {
    const t = heartWith(PARTS);
    // The first heart dies after the replan saved its pieces, before the card is back in Ready.
    t.heart.runner.prepareRetry = () => new Promise(() => {});
    await addCard(t, "APP-1", { writeScope: WIDE });
    await block(t, "APP-1", "attempt_cap", "The run reached the attempt cap twice");
    await until(() => readSplit(t.db, "app", "APP-1") !== null);
    expect(triageRows(t.heart, "app", "APP-1")[0]?.step).toBe("acting");

    stopHeart();
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);
    await h.cards(t.project);
    await triaged({ heart: h });

    expect(triageRows(h, "app", "APP-1")).toHaveLength(1);
    expect(triageRows(h, "app", "APP-1")[0]).toMatchObject({ action: "replan", outcome: "replanned" });
    expect([...t.backend.cards.values()].filter((c) => c.title === "Part two")).toHaveLength(1);
    expect(h.cachedCard("app", "APP-1")?.status).toBe("ready");
  });

  it("keeps the card's branch and pull request for every action", async () => {
    const t = heartWith([
      { title: "Part one", acceptance: ["one works"], writeScope: ["src/a/**", "src/b/**"] },
      { title: "Part two", acceptance: ["two works"], writeScope: ["src/c/**", "src/d/**"] },
    ]);
    await exhaustedReview(t);
    await triaged(t);
    await t.later(triageBackoffMs(0));
    await addCard(t, "APP-2", {
      title: "Wide card",
      writeScope: ["src/a/**", "src/b/**", "src/c/**", "src/d/**"],
    });
    t.db.kvSet("pr:app/APP-2", pr(8, "APP-2"));
    await block(t, "APP-2", "attempt_cap", "The run reached the attempt cap twice");
    await triaged(t, "APP-2");
    await addCard(t, "APP-3", { title: "One-way card" });
    t.db.kvSet("pr:app/APP-3", pr(9, "APP-3"));
    await block(t, "APP-3", "fang_blocked", "Finishing it means publishing the package to npm");
    await triaged(t, "APP-3");

    expect(triageRows(t.heart, "app", "APP-2")[0]?.action).toBe("replan");
    expect(triageRows(t.heart, "app", "APP-3")[0]?.action).toBe("escalate");
    expect(t.froms).toEqual(["branch", "branch"]);
    expect(t.closed()).toBe(0);
    expect(t.db.kvGet("pr:app/APP-1")).toBe(pr(7, "APP-1"));
    expect(t.db.kvGet("pr:app/APP-2")).toBe(pr(8, "APP-2"));
    expect(t.db.kvGet("pr:app/APP-3")).toBe(pr(9, "APP-3"));
  });

  it("never acts on an irreversible decision and escalates it", async () => {
    const t = heartWith();
    await addCard(t);
    await block(
      t,
      "APP-1",
      "fang_blocked",
      "Finishing the migration needs the production database credentials and deleting user data",
    );
    await triaged(t);

    expect(status(t)).toBe("blocked");
    expect(t.froms).toEqual([]);
    expect(triageRows(t.heart, "app", "APP-1")[0]).toMatchObject({
      action: "escalate",
      outcome: "escalated",
    });
    expect(escalations(t)).toHaveLength(1);
    expect(escalations(t)[0]?.body).toContain("irreversible");
    // Whatever the stop planned: publishing or deleting data is never triage's to do.
    for (const reason of [
      "publish the release to npm",
      "delete the production database",
      "rotate the API key",
    ])
      expect(
        classify({
          card: { id: "APP-1", acceptance: [] },
          stop: { cause: "fang_blocked", reason, plan: "retry" },
          findings: [],
          history: { retriesOfCause: 0, retriesOfCard: 0, replans: 0, escalated: false },
          rescuePending: false,
        }).action,
      ).toBe("escalate");
  });
});

describe("blocked-card triage beside the criteria reconciler", () => {
  const criterion = `Given a missing routing row, when it is saved, then the save is refused (test in ${TEST_FILE})`;

  it("records no action of its own for an occurrence the criteria reconciler resolves", async () => {
    const t = heartWith();
    await addCard(t, "APP-1", { acceptance: [criterion], writeScope: ["src/**"] });
    await block(t, "APP-1", "fang_blocked", "the test file is outside the write scope", RETRY);
    await until(
      () =>
        t.heart.eventConsumers.cursor(TRIAGE_CONSUMER) >= t.heart.eventConsumers.cursor("criteria-reconcile"),
    );
    await t.heart.eventConsumers.idle();
    t.heart.eventConsumers.rewind(TRIAGE_CONSUMER);
    await t.heart.eventConsumers.idle();

    const reconciled = t.db.all("SELECT ref FROM digest_items WHERE ref LIKE 'criteria-reconcile:%'");
    expect(reconciled).toHaveLength(1);
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope).toEqual(["src/**", TEST_FILE]);
    expect(triageRows(t.heart, "app", "APP-1")).toEqual([]);
    expect(triageNotes(t)).toHaveLength(0);
    expect(t.froms).toEqual([]);
  });

  it("acts only after the reconciler escalated an occurrence it could not resolve", async () => {
    const t = heartWith();
    await addCard(t, "APP-1", { acceptance: [criterion], writeScope: ["src/**"] });
    // The review is exhausted after its rescue round: no automatic retry, so the reconciler escalates instead of
    // correcting the scope, and the occurrence is triage's.
    t.heart.recovery.spendRescue("app", "APP-1");
    await block(t, "APP-1", "review_exhausted", "Review still requests changes after the rescue round");
    await triaged(t);

    // The reconciler's escalation to the head comes first, then triage's action.
    const reconciler = t.notes.findIndex((n) => n.includes(TEST_FILE));
    const triage = t.notes.findIndex((n) => n.includes("boros triage"));
    expect(reconciler).toBeGreaterThanOrEqual(0);
    expect(triage).toBeGreaterThan(reconciler);
    expect(triageRows(t.heart, "app", "APP-1")).toHaveLength(1);
    expect(triageRows(t.heart, "app", "APP-1")[0]?.action).toBe("retry");
    expect(triageNotes(t)).toHaveLength(1);
    expect(t.db.all("SELECT ref FROM digest_items WHERE ref LIKE 'criteria-reconcile:%'")).toHaveLength(0);
  });
});

describe("blocked-card triage racing a scheduled retry", () => {
  it("decides from the blocked event when the scheduled retry moved the card to Ready first", async () => {
    const t = heartWith();
    await addCard(t);
    t.heart.recovery.record("app", "APP-1", "crash", "the run crashed", RETRY);
    const card = t.heart.cachedCard("app", "APP-1") ?? FAIL();
    // The due retry starts before the consumer runs: it clears the due time and returns the card to Ready.
    await t.heart.setCardStatus(t.project, card, "blocked");
    await t.heart.startDueRetries([t.project]);
    expect(status(t)).toBe("ready");
    await triaged(t);
    t.heart.eventConsumers.rewind(TRIAGE_CONSUMER);
    await t.heart.eventConsumers.idle();

    const rows = triageRows(t.heart, "app", "APP-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "defer", cause: "crash", outcome: "deferred" });
    expect(rows[0]?.reason).toContain("automatic retry");
    // Only the scheduled retry ran: triage neither retried it again nor dropped the occurrence.
    expect(retryComments(t)).toHaveLength(1);
    expect(t.froms).toEqual(["branch"]);
  });
});

function FAIL(): never {
  throw new Error("missing card");
}
