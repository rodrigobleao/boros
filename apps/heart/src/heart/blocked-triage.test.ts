import { execFileSync } from "node:child_process";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import type { BlockCause, RecoveryPlan } from "../pipeline/recovery";
import { ReviewLedger, type TrackedFinding } from "../pipeline/review";
import { finalRoundOf, finalRoundStop } from "../pipeline/runner/rescue-round";
import type { FakeScript } from "../runtimes/fake";
import {
  classify,
  history,
  IRREVERSIBLE_OPTIONS,
  irreversibleStep,
  scopeTooWide,
  TRIAGE_CONSUMER,
  type TriageHistory,
  triageBackoffMs,
  triageRows,
} from "./blocked-triage";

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
const TEST_FILE = "apps/heart/src/routing/plain.test.ts";

/** A heart which records the `from` of every retry it prepares. */
function heartWith(script?: FakeScript) {
  let clock = new Date("2026-12-10T10:00:00.000Z");
  const t = setup(script ?? { respond: () => report("done") }, undefined, { now: () => clock });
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
    // Escalating keeps the branch and the pull request too: nothing was closed and no retry started from scratch.
    expect(t.closed()).toBe(0);
    expect(t.froms).toEqual(["branch", "branch"]);
  });

  it("keeps the card's branch and pull request for every action", async () => {
    const t = heartWith();
    // APP-1 is retried twice, then escalated past the bound.
    await exhaustedReview(t);
    for (let n = 1; n <= 3; n++) {
      if (n > 1) await block(t, "APP-1", "review_exhausted", "Review still requests changes after 2 rounds");
      await triaged(t, "APP-1", n);
      await t.later(n < 3 ? triageBackoffMs(n - 1) : 60 * 60_000);
    }
    // APP-2, with its own pull request, stops for a cause triage defers.
    await addCard(t, "APP-2", { title: "Card APP-2 other" });
    t.db.kvSet("pr:app/APP-2", pr(8, "APP-2"));
    await block(t, "APP-2", "ci_failed", "CI still fails after 3 fix attempts");
    await triaged(t, "APP-2");

    expect(triageRows(t.heart, "app", "APP-1").map((r) => r.action)).toEqual(["retry", "retry", "escalate"]);
    expect(triageRows(t.heart, "app", "APP-2").map((r) => r.action)).toEqual(["defer"]);
    // Every retry started on the card's branch, no pull request was closed, and both are still recorded.
    expect(t.froms).toEqual(["branch", "branch"]);
    expect(t.closed()).toBe(0);
    expect(t.db.kvGet("pr:app/APP-1")).toBe(pr(7, "APP-1"));
    expect(t.db.kvGet("pr:app/APP-2")).toBe(pr(8, "APP-2"));
  });
});

describe("blocked-card triage and the Boros Head chat (boros#1600)", () => {
  it("narrates a card blocked and then retried by triage and posts neither in the Boros Head chat", async () => {
    const t = heartWith();
    // The heart's own noteForHead, not the recording stand-in: what it posts lands in the head's chat.
    Reflect.deleteProperty(t.heart, "noteForHead");
    const head = t.heart.head("app");
    const published: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message" && m.message.sessionId === head.id) published.push(m.message.text);
    });
    await exhaustedReview(t);
    await triaged(t);
    await t.later(triageBackoffMs(0));
    expect(status(t)).toBe("ready");
    await t.heart.eventConsumers.idle();

    const narrated = t.heart.narrator
      .list("app")
      .filter((n) => n.kind === "card.status_changed" && n.card === "APP-1")
      .map((n) => n.what);
    expect(narrated).toContain("card APP-1 moved from ready to blocked.");
    expect(narrated).toContain("card APP-1 moved from blocked to ready.");
    expect([...t.heart.sessions.messages(head.id).map((m) => m.text), ...published]).toEqual([]);
    // The head still hears of the retry with its next turn.
    expect(t.heart.headNotes.get(head.id)?.some((n) => n.includes("boros triage retries it"))).toBe(true);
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
    // How many actions triage had finished when the reconciler's escalation reached the head.
    const doneAtEscalation: number[] = [];
    const note = t.heart.noteForHead;
    t.heart.noteForHead = (project, text, session) => {
      if (text.includes(TEST_FILE))
        doneAtEscalation.push(triageRows(t.heart, "app", "APP-1").filter((r) => r.step === "done").length);
      note.call(t.heart, project, text, session);
    };
    await block(t, "APP-1", "review_exhausted", "Review still requests changes after the rescue round");
    await triaged(t);

    // The reconciler's escalation to the head comes first, then triage's action.
    expect(doneAtEscalation).toEqual([0]);
    expect(triageRows(t.heart, "app", "APP-1")).toHaveLength(1);
    expect(triageRows(t.heart, "app", "APP-1")[0]?.action).toBe("retry");
    expect(triageNotes(t)).toHaveLength(1);
    expect(t.db.all("SELECT ref FROM digest_items WHERE ref LIKE 'criteria-reconcile:%'")).toHaveLength(0);
  });
});

describe("blocked-card triage on a real run", () => {
  const BRANCH = "feat/APP-1-card-app-1";
  const PROBLEM = "the retry path never checks the lease";
  /** A reviewer's verdict asking for one change with evidence (ADR 0048). */
  const changes = `\`\`\`boros-verdict\n${JSON.stringify({
    verdict: "changes",
    findings: [
      { severity: "blocking", file: "src/a.ts", summary: PROBLEM, evidence: `src/a.ts:1 shows ${PROBLEM}` },
    ],
  })}\n\`\`\``;

  it("retries an exhausted review on its existing branch and pull request, with the open finding quoted and audited", async () => {
    let retried = false;
    let turns = 0;
    const t = heartWith({
      respond: (opts, text) => {
        if (opts.level === "investigator") {
          if (text.startsWith("Verify the findings")) return "ok";
          return retried ? approve : changes;
        }
        return report("done");
      },
      writes: () => ({ "src/a.ts": `turn ${++turns}\n` }),
    });
    // No rescue AI can start: the second round's fix stops the card for review_exhausted with no split asked (the cap
    // and rounds without progress ask for one since ADR 0117).
    t.settings.update({ quality: { approvalRisks: [] } });
    const start = t.heart.sessions.start.bind(t.heart.sessions);
    Object.assign(t.heart.sessions, {
      start: (...args: Parameters<typeof start>) => {
        if (args[0].role === "rescue") throw new Error("no rescue AI is installed");
        return start(...args);
      },
    });
    await addCard(t);
    // The review asks for the same change in both rounds: the rescue round cannot start, so it stops for review_exhausted.
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(status(t)).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("review_exhausted");
    const tip = git(t.code, "rev-parse", BRANCH).trim();
    expect(t.backend.prs).toHaveLength(1);
    const number = t.backend.prs[0]?.number;

    await triaged(t);
    const [row] = triageRows(t.heart, "app", "APP-1");
    expect(row).toMatchObject({ action: "retry", cause: "review_exhausted", outcome: "scheduled" });
    const notes = triageNotes(t);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.title).toContain("triage retries it on its branch");
    expect(notes[0]?.detail).toContain("1 open review finding");
    expect(notes[0]?.detail).toContain(PROBLEM);

    // The retry comes due, and the card runs again.
    retried = true;
    const before = t.fake.sessions.length;
    await t.later(triageBackoffMs(0));
    expect(status(t)).toBe("ready");
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();

    const fang = t.fake.sessions.slice(before).find((o) => o.level === "executor");
    expect(fang?.instructions).toContain("boros triage (#1278)");
    expect(fang?.instructions).toContain(PROBLEM);
    // On its branch: the earlier work is an ancestor of what it pushed, and the same pull request carried it.
    expect(t.froms).toEqual(["branch"]);
    execFileSync("git", ["merge-base", "--is-ancestor", tip, BRANCH], { cwd: t.code });
    expect(git(t.code, "rev-parse", BRANCH).trim()).not.toBe(tip);
    expect(t.backend.prs).toHaveLength(1);
    expect(t.backend.prs[0]?.number).toBe(number);
    expect(t.closed()).toBe(0);
    expect(status(t)).toBe("done");
  });
});

describe("blocked-card triage racing a scheduled retry", () => {
  it("decides from the blocked event when the scheduled retry moved the card to Ready first", async () => {
    const t = heartWith();
    await addCard(t);
    // The consumers are held: the blocked event waits in the log while the due retry runs.
    t.heart.eventConsumers.stop();
    t.heart.recovery.record("app", "APP-1", "crash", "the run crashed", RETRY);
    await t.heart.setCardStatus(t.project, t.heart.cachedCard("app", "APP-1") ?? FAIL(), "blocked");
    await t.heart.startDueRetries([t.project]);
    expect(status(t)).toBe("ready");
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(triageRows(t.heart, "app", "APP-1")).toEqual([]);

    // A heart that consumes the event now finds the card Ready with nothing pending, and decides from the event.
    stopHeart();
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);
    await h.cards(t.project);
    await triaged({ heart: h });
    h.eventConsumers.rewind(TRIAGE_CONSUMER);
    await h.eventConsumers.idle();

    const rows = triageRows(h, "app", "APP-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "defer", cause: "crash", outcome: "deferred" });
    expect(rows[0]?.reason).toContain("automatic retry");
    // Only the scheduled retry ran: triage neither retried it again nor dropped the occurrence.
    expect(retryComments(t)).toHaveLength(1);
    expect(t.froms).toEqual(["branch"]);
    expect(h.cachedCard("app", "APP-1")?.status).toBe("ready");
  });
});

describe("blocked-card triage of a card too wide for one run", () => {
  const files = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `src/mod/f${String(i + from).padStart(2, "0")}.ts`);
  const PIECES = [
    { title: "First half", acceptance: ["the first half works"], writeScope: files(0, 2) },
    { title: "Second half", acceptance: ["the second half works"], writeScope: files(2, 4) },
  ];

  /** A heart whose replan sessions answer with PIECES (or the pieces given). */
  function wideHeart(pieces: unknown[] = PIECES) {
    let replans = 0;
    const t = heartWith({
      respond: (opts) => {
        if (opts.instructions.includes("You are the boros replanner")) {
          replans++;
          return `\`\`\`boros-replan\n${JSON.stringify({ pieces })}\n\`\`\``;
        }
        return report("done");
      },
    });
    t.settings.update({ scheduler: { scopeCap: 3 } });
    return { ...t, replans: () => replans };
  }

  const undo = (t: Env) =>
    t.db.all<{ card_id: string; action: string }>("SELECT card_id, action FROM undo_log ORDER BY seq");

  it("splits a card whose stop shows its scope is too wide with update_card and create_cards instead of retrying it", async () => {
    const t = wideHeart();
    await addCard(t, "APP-1", { writeScope: files(0, 4) });
    t.db.kvSet("pr:app/APP-1", pr(7, "APP-1"));
    await block(t, "APP-1", "attempt_cap", "The run reached the attempt cap twice, even after a wrap-up");
    await triaged(t);

    const [row] = triageRows(t.heart, "app", "APP-1");
    expect(row).toMatchObject({ action: "split", cause: "attempt_cap", outcome: "split" });
    expect(t.replans()).toBe(1);
    // The card itself became the first piece (update_card), the second is a new card after it (create_cards).
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope.slice(0, 2)).toEqual(files(0, 2));
    const second = [...t.backend.cards.values()].find((c) => c.title === "Second half");
    expect(second?.dependsOn).toEqual(["APP-1"]);
    expect(undo(t).map((u) => u.action)).toEqual(expect.arrayContaining(["update_card", "create_cards"]));
    // Not retried: no automatic retry scheduled, the first piece is back in Ready on its branch with the split's brief.
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(status(t)).toBe("ready");
    expect(t.froms).toEqual(["branch"]);
    expect(retryComments(t).at(-1)?.body).toContain("boros split it into smaller cards");
    expect(t.closed()).toBe(0);
    expect(t.db.kvGet("pr:app/APP-1")).toBe(pr(7, "APP-1"));
    expect(triageNotes(t)[0]?.title).toContain(`triage split it into APP-1, ${second?.id}`);
  });

  it("posts a split in the Boros Head chat, since no event narrates it (boros#1600)", async () => {
    const t = wideHeart();
    // The heart's own noteForHead, not the recording stand-in: what it posts lands in the head's chat.
    Reflect.deleteProperty(t.heart, "noteForHead");
    const head = t.heart.head("app");
    await addCard(t, "APP-1", { writeScope: files(0, 4) });
    await block(t, "APP-1", "attempt_cap", "The run reached the attempt cap twice, even after a wrap-up");
    await triaged(t);

    expect(triageRows(t.heart, "app", "APP-1")[0]).toMatchObject({ action: "split", outcome: "split" });
    const posted = t.heart.sessions.messages(head.id).map((m) => m.text);
    expect(posted.filter((m) => m.includes("boros triage split it into APP-1, "))).toHaveLength(1);
  });

  it("leaves the first piece in the long-term backlog when the user parks it while its retry is prepared (ADR 0109)", async () => {
    const t = wideHeart();
    await addCard(t, "APP-1", { writeScope: files(0, 4) });
    await block(t, "APP-1", "attempt_cap", "The run reached the attempt cap twice, even after a wrap-up");
    const prepare = t.heart.runner.prepareRetry.bind(t.heart.runner);
    t.heart.runner.prepareRetry = async (...args: Parameters<typeof prepare>) => {
      const done = await prepare(...args);
      const card = t.backend.cards.get("app/APP-1");
      if (!card) throw new Error("APP-1 is missing");
      const parked = { ...card, status: "backlog" as const, backlog: "long-term" as const };
      await t.backend.updateCard(t.project, parked);
      t.heart.cacheCard("app", parked);
      return done;
    };
    await triaged(t);

    const [row] = triageRows(t.heart, "app", "APP-1");
    expect(row).toMatchObject({
      action: "split",
      outcome: "split: the card was left in the long-term backlog",
    });
    expect(t.heart.cachedCard("app", "APP-1")).toMatchObject({ status: "backlog", backlog: "long-term" });
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("backlog");
  });

  it("splits a card whose fang asks for smaller cards in place of its pending automatic retry", async () => {
    const t = wideHeart();
    await addCard(t, "APP-1", { writeScope: files(0, 4) });
    await block(
      t,
      "APP-1",
      "fang_blocked",
      "This card is too big for one run: split it into smaller cards",
      RETRY,
    );
    await triaged(t);
    await t.later(60 * 60_000);

    expect(triageRows(t.heart, "app", "APP-1")[0]).toMatchObject({ action: "split", outcome: "split" });
    expect(t.replans()).toBe(1);
    // ADR 0040's retry was dropped: the card went back to Ready once, as the first piece.
    expect(retryComments(t)).toHaveLength(1);
    expect(t.froms).toEqual(["branch"]);
  });

  it("gives a card whose replan answers one piece its final round, never escalating it as an error (boros#1703)", async () => {
    const t = wideHeart([{ title: "All of it", acceptance: ["it works"], writeScope: files(0, 4) }]);
    await addCard(t, "APP-1", { writeScope: files(0, 4) });
    await block(
      t,
      "APP-1",
      "review_exhausted",
      "The review rounds reached quality.reviewRoundCap (5) with blocking findings still open (3, 2, 2, 1, 1 after each round): boros splits the card into smaller cards, each reviewed in full.",
    );
    await triaged(t);

    expect(triageRows(t.heart, "app", "APP-1")[0]).toMatchObject({ action: "split", outcome: "final round" });
    expect(t.replans()).toBe(1);
    expect(escalations(t)).toEqual([]);
    expect(finalRoundOf(t.db, "app", "APP-1")).toBe("due");
    expect(status(t)).toBe("ready");
    expect(t.froms).toEqual(["branch"]);
    expect(retryComments(t).at(-1)?.body).toContain("final clean round");
    expect([...t.backend.cards.values()].map((c) => c.id)).toEqual(["APP-1"]);
  });

  it("leaves a card that had its final clean round to the digest, neither retried nor split (boros#1703)", () => {
    const decision = classify({
      card: { id: "APP-1", acceptance: ["it works"] },
      stop: {
        cause: "review_exhausted",
        reason: `${finalRoundStop("it writes one file, src/a.ts", [2, 2, 2, 1])}\n\nReview still requests changes after 4 rounds: round 4 asked 1 change. Still open: split the card`,
        plan: "digest",
      },
      findings: [],
      history: {
        retriesOfCause: 0,
        retriesOfCard: 0,
        escalated: false,
        escalatedIrreversible: false,
        split: false,
      },
      rescuePending: false,
    });
    expect(decision).toMatchObject({ action: "defer" });
    expect(decision.reason).toContain("final clean round");
  });

  it("escalates instead of splitting a card that is too wide again after a split", async () => {
    const t = wideHeart();
    await addCard(t, "APP-1", { writeScope: files(0, 4) });
    await block(t, "APP-1", "attempt_cap", "The run reached the attempt cap twice");
    await triaged(t);
    await block(t, "APP-1", "attempt_cap", "The run reached the attempt cap twice");
    await triaged(t, "APP-1", 2);

    expect(triageRows(t.heart, "app", "APP-1").map((r) => r.action)).toEqual(["split", "escalate"]);
    expect(t.replans()).toBe(1);
    expect(escalations(t)).toHaveLength(1);
  });
});

describe("blocked-card triage of an irreversible step", () => {
  const card = { id: "APP-1", acceptance: ["it works"] };
  const fresh: TriageHistory = {
    retriesOfCause: 0,
    retriesOfCard: 0,
    escalated: false,
    escalatedIrreversible: false,
    split: false,
  };
  const decide = (reason: string, history = fresh) =>
    classify({
      card,
      stop: { cause: "review_exhausted", reason, plan: "retry" },
      findings: [FINDING],
      history,
      rescuePending: false,
    });

  it("never acts on an irreversible decision and escalates it, for deleting data, credentials and publishing", () => {
    const cases: [string, string][] = [
      ["The fix needs to drop the users table in production", "deleting data"],
      ["It needs a destructive migration of the cards database", "deleting data"],
      ["The deploy needs the production API key, which only the user holds", "credentials"],
      ["Rotate the signing keys before the release", "credentials"],
      ["Finishing it means running npm publish for the package", "publishing"],
      ["It must publish the release to the app store", "publishing"],
    ];
    for (const [reason, step] of cases) {
      expect(irreversibleStep(reason)).toBe(step);
      // Even a cause triage retries, with a retry already planned and findings to quote: no action, one escalation.
      const decision = decide(reason);
      expect(decision.action).toBe("escalate");
      expect(decision.reason).toContain(`irreversible step (${step})`);
      expect(decision.brief).toBe(IRREVERSIBLE_OPTIONS);
      // An escalation for the bound said nothing of the step: the human is told of it now.
      expect(decide(reason, { ...fresh, retriesOfCause: 2, escalated: true }).action).toBe("escalate");
      // Told once: a second stop for it is held, still without an action.
      expect(decide(reason, { ...fresh, escalated: true, escalatedIrreversible: true }).action).toBe("hold");
    }
    expect(irreversibleStep("Review still requests changes after the rescue round")).toBeNull();
    expect(scopeTooWide({ cause: "review_exhausted", reason: "drop the users table" })).toBe(false);
  });

  it("does not stop a review_exhausted card for a secret named in a quoted finding", () => {
    const reason =
      "Review still requests changes after 3 rounds:\n[F37] Both report responses can expose a secret in a proposal's JSON property name with transcript masking enabled. ADR 0104 requires report text to be masked like transcripts";
    expect(irreversibleStep(reason)).toBeNull();
    const decision = classify({
      card,
      stop: { cause: "review_exhausted", reason, plan: "digest" },
      findings: [FINDING],
      history: fresh,
      rescuePending: false,
    });
    expect(decision.action).toBe("retry");
    const oneLine =
      "Review still requests changes after 3 rounds: Both report responses can expose a secret in a JSON property name; the credentials are masked.";
    expect(irreversibleStep(oneLine)).toBeNull();
  });

  const blocked = (reason: string) =>
    classify({
      card,
      stop: { cause: "fang_blocked", reason, plan: "retry" },
      findings: [],
      history: fresh,
      rescuePending: false,
    });

  it("still escalates a stop that needs a GitHub token", () => {
    const reason = "The push needs a GitHub token, which only the user holds";
    expect(irreversibleStep(reason)).toBe("credentials");
    expect(decide(reason).action).toBe("escalate");
    expect(blocked(reason).action).toBe("escalate");
  });

  it("still escalates a stop whose migration drops user data", () => {
    const reason = "The migration must drop the users table and its rows";
    expect(irreversibleStep(reason)).toBe("deleting data");
    expect(decide(reason).action).toBe("escalate");
    expect(blocked(reason).action).toBe("escalate");
  });

  it("still escalates a stop that needs publishing, however the fang writes the command", () => {
    const reasons = [
      "The release requires running npm publish.",
      "The release requires running `npm publish`.",
      'The release requires running "npm publish".',
      "The release requires running “npm publish”.",
      "The release is blocked. Still open: publish the package to npm.",
      // Its own need next to quoted evidence: the need still counts.
      'The log says "401 Unauthorized", so the release requires running "npm publish" by hand.',
    ];
    for (const reason of reasons) {
      expect(irreversibleStep(reason, "fang_blocked")).toBe("publishing");
      // A stop with an automatic retry planned: escalated, never left to that retry.
      expect(blocked(reason).action).toBe("escalate");
    }
  });

  it("escalates what a fang needs even when its summary opens like a review stop", () => {
    const reason = "Review still requests changes after 3 rounds: fixing them requires running npm publish";
    expect(irreversibleStep(reason, "fang_blocked")).toBe("publishing");
    expect(blocked(reason).action).toBe("escalate");
  });

  it("escalates a rescue round that could not start for a missing credential", () => {
    const reason =
      "The review still requests changes and the rescue round could not start: no API key for the rescue AI";
    expect(irreversibleStep(reason, "review_exhausted")).toBe("credentials");
    expect(decide(reason).action).toBe("escalate");
  });

  it("ignores words inside quoted evidence and findings alone", () => {
    const quoted = [
      'Blocked: the log says "delete the user data" and "rotate the secret"',
      'Blocked: the log says "Suggested command:\nnpm publish the package"',
      "Blocked: the reviewer wrote “publish the package\nto npm with the deploy token”",
      'The test fails. Evidence: "the fixture drops the users table", "npm publish is mocked"',
      "Finding F4 reads: “For `The release requires running npm publish.`, line 109 removes the command”",
    ];
    for (const reason of quoted) {
      expect(irreversibleStep(reason, "fang_blocked")).toBeNull();
      expect(blocked(reason).action).toBe("defer");
    }
    // The rescue round's stop: its header, then the last open finding quoted after `Still open:`.
    const rescued =
      "Review still requests changes after 3 rounds, the last by the rescue AI claude: round 1 asked 3 changes, round 2 asked 2 changes, round 3 asked 1 change. Still open: Triage misses a required publishing step when the fang runs npm publish with a secret";
    expect(irreversibleStep(rescued, "review_exhausted")).toBeNull();
    expect(decide(rescued).action).toBe("defer");
  });

  it("escalates a blocked card whose stop needs an irreversible step and drops its pending automatic retry", async () => {
    const t = heartWith();
    await addCard(t);
    await block(
      t,
      "APP-1",
      "fang_blocked",
      "The migration must drop the users table, which deletes data",
      RETRY,
    );
    await triaged(t);
    await t.later(60 * 60_000);

    expect(triageRows(t.heart, "app", "APP-1")[0]).toMatchObject({
      action: "escalate",
      outcome: "escalated",
    });
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(status(t)).toBe("blocked");
    expect(retryComments(t)).toHaveLength(0);
    const asked = escalations(t);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.body).toContain("irreversible step (deleting data)");
    expect(asked[0]?.body).toContain(IRREVERSIBLE_OPTIONS);
  });

  it("tells the human again when the heart restarts during the escalation's comment post", async () => {
    const t = heartWith();
    await addCard(t);
    // The first heart dies while posting: its comment never returns.
    const post = t.backend.comment.bind(t.backend);
    let hung = 0;
    t.backend.comment = (...args: Parameters<typeof post>) => {
      if (args[2].startsWith("### boros needs one decision")) {
        hung++;
        return new Promise<never>(() => {});
      }
      return post(...args);
    };
    await block(
      t,
      "APP-1",
      "fang_blocked",
      "The migration must drop the users table, which deletes data",
      RETRY,
    );
    await until(() => hung === 1);
    // Still `decided`, not `acting`: the human was not told yet.
    expect(triageRows(t.heart, "app", "APP-1")[0]?.step).toBe("decided");
    expect(escalations(t)).toHaveLength(0);

    stopHeart();
    t.backend.comment = post;
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);
    await h.cards(t.project);
    await triaged({ heart: h });

    expect(triageRows(h, "app", "APP-1")[0]).toMatchObject({ action: "escalate", outcome: "escalated" });
    expect(escalations(t)).toHaveLength(1);
  });

  it("drops the automatic retry of a second irreversible stop without telling the human again", async () => {
    const t = heartWith();
    await addCard(t);
    const reason = "The migration must drop the users table, which deletes data";
    await block(t, "APP-1", "fang_blocked", reason, RETRY);
    await triaged(t);
    await t.heart.setCardStatus(t.project, t.heart.cachedCard("app", "APP-1") ?? FAIL(), "ready");
    await block(t, "APP-1", "fang_blocked", reason, RETRY);
    await triaged(t, "APP-1", 2);
    await t.later(60 * 60_000);

    expect(triageRows(t.heart, "app", "APP-1").map((r) => [r.action, r.outcome])).toEqual([
      ["escalate", "escalated"],
      ["hold", "held"],
    ]);
    expect(t.heart.recovery.get("app", "APP-1")?.dueAt).toBeNull();
    expect(status(t)).toBe("blocked");
    expect(retryComments(t)).toHaveLength(0);
    expect(escalations(t)).toHaveLength(1);
  });

  it("escalates an irreversible stop of a card already escalated for reaching the bound of its cause", async () => {
    const t = heartWith();
    await exhaustedReview(t);
    for (let n = 1; n <= 3; n++) {
      if (n > 1) await block(t, "APP-1", "review_exhausted", "Review still requests changes after 2 rounds");
      await triaged(t, "APP-1", n);
      await t.later(n < 3 ? triageBackoffMs(n - 1) : 60 * 60_000);
    }
    await t.heart.setCardStatus(t.project, t.heart.cachedCard("app", "APP-1") ?? FAIL(), "ready");
    await block(
      t,
      "APP-1",
      "review_exhausted",
      "The fix needs the production API key, which only the user holds",
    );
    await triaged(t, "APP-1", 4);

    expect(triageRows(t.heart, "app", "APP-1").map((r) => r.action)).toEqual([
      "retry",
      "retry",
      "escalate",
      "escalate",
    ]);
    const asked = escalations(t);
    expect(asked).toHaveLength(2);
    expect(asked[1]?.body).toContain("irreversible step (credentials)");
    expect(retryComments(t)).toHaveLength(2);
  });
});

describe("blocked-card triage history (sweep #49, #50)", () => {
  function seed(
    t: ReturnType<typeof heartWith>,
    rows: Array<[number, string, string, string | null, string | null]>,
  ) {
    for (const [seq, action, cause, outcome, brief] of rows)
      t.heart.d.db.run(
        `INSERT INTO blocked_triage(event_seq, project, card_id, cause, action, reason, brief, step, outcome, decided_at)
           VALUES (?, 'app', 'APP-1', ?, ?, 'r', ?, 'done', ?, '2026-12-10T10:00:00.000Z')`,
        seq,
        cause,
        action,
        brief,
        outcome,
      );
  }

  it("does not count a skipped escalation as told, so the next irreversible stop is escalated", () => {
    const t = heartWith();
    seed(t, [[1, "escalate", "fang_blocked", "skipped: superseded", IRREVERSIBLE_OPTIONS]]);
    expect(history(t.heart, "app", "APP-1", "fang_blocked")).toMatchObject({
      escalated: false,
      escalatedIrreversible: false,
    });
  });

  it("counts a split that failed and escalated as both split and escalated", () => {
    const t = heartWith();
    seed(t, [[1, "split", "fang_blocked", "escalated: the split failed", null]]);
    expect(history(t.heart, "app", "APP-1", "fang_blocked")).toMatchObject({ split: true, escalated: true });
  });
});

function FAIL(): never {
  throw new Error("missing card");
}

describe("blocked-card triage of a card moved to the long-term backlog (boros#1553, ADR 0109)", () => {
  it("never brings back to Ready a card the user parked in the long-term backlog before triage acted", async () => {
    const t = heartWith();
    // The first heart dies after deciding, before acting: its read of the cards never returns.
    const read = t.heart.cards.bind(t.heart);
    t.heart.cards = (p) =>
      t.heart.cachedCard("app", "APP-1")?.status === "blocked" ? new Promise(() => {}) : read(p);
    await exhaustedReview(t);
    await until(() => triageRows(t.heart, "app", "APP-1").length === 1);
    expect(triageRows(t.heart, "app", "APP-1")[0]?.action).toBe("retry");

    // Meanwhile the user parks it in the long-term backlog.
    const card = t.backend.cards.get("app/APP-1");
    if (!card) throw new Error("APP-1 is missing");
    await t.backend.updateCard(t.project, { ...card, status: "backlog", backlog: "long-term" });

    stopHeart();
    const h = new Heart({ ...t.heart.d });
    replaceHeart(h);
    await h.cards(t.project);
    await triaged({ heart: h });
    await t.later(triageBackoffMs(0), h);

    expect(triageRows(h, "app", "APP-1")[0]?.outcome).toBe("skipped: the card is in the long-term backlog");
    expect(h.cachedCard("app", "APP-1")?.status).toBe("backlog");
    expect(retryComments(t)).toHaveLength(0);
  });
});
