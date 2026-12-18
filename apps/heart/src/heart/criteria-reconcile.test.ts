import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { correctionText, findContradiction, reconcile, testPathsOf } from "./criteria-reconcile";

afterEach(stopHeart);

const PROTECTED = [".claude/**"];
/** The file #1271's review asked a test in, outside that card's write scope. */
const TEST_FILE = "apps/heart/src/routing/plain.test.ts";
const CRITERION = `Given an AI setup with a missing routing row, when it is saved, then the save is refused (test in ${TEST_FILE})`;

type Env = ReturnType<typeof setup>;
type Stop = "retry" | "digest" | "none";

/** APP-1 with these criteria, stopped by boros: with an automatic retry due, with none (the digest), or by hand. */
async function blockedCard(
  acceptance: string[],
  writeScope: string[],
  stop: Stop = "retry",
  before?: (t: Env) => void,
  spec?: { dir: string; phase: string },
) {
  const t = setup({ respond: () => report("done") });
  const notes: string[] = [];
  t.heart.noteForHead = (_project, note) => {
    notes.push(note);
  };
  before?.(t);
  const project = t.heart.projects.get("app");
  const card = Card.parse({
    ...newCard("APP-1", { acceptance, writeScope }),
    ...(spec ? { spec } : {}),
    project: "app",
    createdAt: "2026-12-08T00:00:00Z",
    status: "ready",
  });
  await t.backend.createCard(project, card);
  await t.heart.boardCards(project);
  // As the runner's stop does: the stop and its plan are stored before the status changes (ADR 0040).
  if (stop === "retry")
    t.heart.recovery.record("app", "APP-1", "fang_blocked", "the test file is outside the write scope", {
      kind: "retry",
      attempt: 1,
      of: 1,
      dueAt: "2026-12-08T00:00:00.000Z",
    });
  if (stop === "digest")
    t.heart.recovery.record("app", "APP-1", "ci_failed", "CI failed after its fixes", {
      kind: "digest",
      why: "the run's CI fixes were used up",
    });
  await t.heart.setCardStatus(project, card, "blocked");
  await t.heart.eventConsumers.idle();
  return { t, project, card, notes };
}

const cached = (t: Env) => t.heart.cachedCard("app", "APP-1");
const corrections = (t: Env) => t.backend.comments.filter((c) => c.body.includes("reconciled"));
const digestNotes = (t: Env) =>
  t.db.all<{ detail: string }>("SELECT detail FROM digest_items WHERE ref LIKE 'criteria-reconcile:%'");

describe("criteria reconciliation", () => {
  it("adds only the exact test path to the write scope and returns the card to Ready", async () => {
    const { t, project } = await blockedCard([CRITERION], ["src/**"]);
    expect(cached(t)?.writeScope).toEqual(["src/**", TEST_FILE]);
    const comment = corrections(t)[0]?.body ?? "";
    expect(comment).toContain(`Criterion (before and after): ${CRITERION}`);
    expect(comment).toContain("Write scope before: `src/**`");
    expect(comment).toContain(`Write scope after: \`src/**\`, \`${TEST_FILE}\``);
    const note = digestNotes(t);
    expect(note).toHaveLength(1);
    expect(note[0]?.detail).toContain(`Added \`${TEST_FILE}\`.`);
    expect(note[0]?.detail).toContain("Scope before: src/**.");
    expect(note[0]?.detail).toContain(`Scope after: src/**, ${TEST_FILE}.`);
    expect(note[0]?.detail).toContain(`Criterion: ${CRITERION}`);
    // The stop's own automatic retry returns it to Ready (ADR 0040), now with the scope the criterion needs.
    await t.heart.startDueRetries([project]);
    expect(cached(t)?.status).toBe("ready");
    expect(cached(t)?.writeScope).toEqual(["src/**", TEST_FILE]);
  });

  it("changes nothing and escalates once for two criteria that assert opposite outcomes", async () => {
    const { t, notes } = await blockedCard(
      ["The login endpoint accepts an expired token", "The login endpoint rejects an expired token"],
      ["src/**"],
    );
    expect(cached(t)?.status).toBe("blocked");
    expect(cached(t)?.writeScope).toEqual(["src/**"]);
    expect(corrections(t)).toHaveLength(0);
    t.heart.eventConsumers.rewind("criteria-reconcile");
    await t.heart.eventConsumers.idle();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("The login endpoint accepts an expired token");
    expect(notes[0]).toContain("The login endpoint rejects an expired token");
  });

  it("changes nothing for opposite criteria that name different test files", async () => {
    const accepts = "The login endpoint accepts an expired token (test in tests/accept.test.ts)";
    const rejects = "The login endpoint rejects an expired token (test in tests/reject.test.ts)";
    const { t, notes } = await blockedCard([accepts, rejects], ["src/**"]);
    expect(cached(t)?.writeScope).toEqual(["src/**"]);
    expect(corrections(t)).toHaveLength(0);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(accepts);
    expect(notes[0]).toContain(rejects);
  });

  it("does not apply a correction that touches a protected path and escalates", async () => {
    const path = ".claude/rules/lessons/general.test.ts";
    const { t, notes } = await blockedCard([`It is covered by a test in ${path}`], ["src/**"]);
    expect(cached(t)?.status).toBe("blocked");
    expect(cached(t)?.writeScope).toEqual(["src/**"]);
    expect(corrections(t)).toHaveLength(0);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("protected");
    expect(notes[0]).toContain(path);
    const kind = (path: string, more: string[] = []) =>
      reconcile({ repo: "web", writeScope: [], acceptance: [`a test in ${path}`, ...more] }, PROTECTED).kind;
    expect(kind("brain/constitution.test.ts")).toBe("protected");
    expect(kind("apps/heart/src/sandbox/policy.test.ts")).toBe("protected");
    expect(kind("packages/shared/src/settings/scope.test.ts")).toBe("protected");
    expect(kind("docs/adr/0001-x.test.md")).toBe("protected");
    expect(kind("../other/src/a.test.ts")).toBe("protected");
    // One protected path among the missing ones: none is added.
    expect(kind("src/a.test.ts", ["and a test in brain/constitution.test.ts"])).toBe("protected");
  });

  it("records at most one correction when the same event is consumed twice", async () => {
    const { t } = await blockedCard([CRITERION], ["src/**"]);
    t.heart.eventConsumers.rewind("criteria-reconcile");
    await t.heart.eventConsumers.idle();
    t.heart.eventConsumers.rewind("criteria-reconcile");
    await t.heart.eventConsumers.idle();
    expect(corrections(t)).toHaveLength(1);
    expect(cached(t)?.writeScope).toEqual(["src/**", TEST_FILE]);
    expect(digestNotes(t)).toHaveLength(1);
  });

  it("posts the comment once when the correction is interrupted after it", async () => {
    let interrupted = 0;
    const { t } = await blockedCard([CRITERION], ["src/**"], "retry", (env) => {
      const record = env.heart.digest.recordNote.bind(env.heart.digest);
      env.heart.digest.recordNote = (...args: Parameters<typeof record>) => {
        if (args[1].ref.startsWith("criteria-reconcile:") && interrupted++ === 0)
          throw new Error("stopped after the comment");
        record(...args);
      };
    });
    // The consumer delivers the same event again by itself.
    await until(() => digestNotes(t).length === 1);
    await t.heart.eventConsumers.idle();
    expect(interrupted).toBe(2);
    expect(corrections(t)).toHaveLength(1);
  });
});

describe("criteria reconciliation recovery", () => {
  it("keeps a card blocked when its stop has no automatic retry", async () => {
    const { t, project, notes } = await blockedCard([CRITERION], ["src/**"], "digest");
    await t.heart.startDueRetries([project]);
    expect(cached(t)?.status).toBe("blocked");
    expect(cached(t)?.writeScope).toEqual(["src/**"]);
    expect(corrections(t)).toHaveLength(0);
    expect(digestNotes(t)).toHaveLength(0);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("`ci_failed`");
    expect(notes[0]).toContain(TEST_FILE);
  });

  it("leaves a card blocked by hand as it is", async () => {
    const { t, notes } = await blockedCard([CRITERION], ["src/**"], "none");
    expect(cached(t)?.status).toBe("blocked");
    expect(cached(t)?.writeScope).toEqual(["src/**"]);
    expect(corrections(t)).toHaveLength(0);
    expect(notes).toHaveLength(1);
  });

  it("finishes the correction's records when the comment failed and the card's retry started meanwhile", async () => {
    let failures = 1;
    // Set up as blockedCard does, without waiting for every consumer to be idle: blocked-card triage (#1278) waits
    // for the reconciler to be done with the event, so an idle heart would already have retried the comment.
    const t = setup({ respond: () => report("done") });
    const original = t.backend.comment.bind(t.backend);
    t.backend.comment = async (...args: Parameters<typeof original>) => {
      if (args[2].includes("reconciled") && failures-- > 0) throw new Error("GitHub is down");
      return original(...args);
    };
    const project = t.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("APP-1", { acceptance: [CRITERION], writeScope: ["src/**"] }),
      project: "app",
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
    });
    await t.backend.createCard(project, card);
    await t.heart.boardCards(project);
    t.heart.recovery.record("app", "APP-1", "fang_blocked", "the test file is outside the write scope", {
      kind: "retry",
      attempt: 1,
      of: 1,
      dueAt: "2026-12-08T00:00:00.000Z",
    });
    await t.heart.setCardStatus(project, card, "blocked");
    // The scope is corrected, then the comment fails: the consumer waits to retry the event.
    await until(() => failures === 0);
    expect(cached(t)?.writeScope).toEqual(["src/**", TEST_FILE]);
    expect(corrections(t)).toHaveLength(0);
    await t.heart.startDueRetries([project]);
    expect(cached(t)?.status).toBe("ready");
    // The consumer retries the same event by itself, although the card is no longer blocked.
    await until(() => corrections(t).length === 1);
    await t.heart.eventConsumers.idle();
    expect(corrections(t)).toHaveLength(1);
    expect(digestNotes(t)).toHaveLength(1);
    expect(cached(t)?.status).toBe("ready");
  });
});

describe("criteria reconciliation racing the due retry", () => {
  it("corrects the scope of a card whose due retry started before the consumer ran", async () => {
    const t = setup({ respond: () => report("done") });
    const project = t.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("APP-1", { acceptance: [CRITERION], writeScope: ["src/**"] }),
      project: "app",
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
    });
    await t.backend.createCard(project, card);
    await t.heart.boardCards(project);
    t.heart.recovery.record("app", "APP-1", "fang_blocked", "the test file is outside the write scope", {
      kind: "retry",
      attempt: 1,
      of: 1,
      dueAt: "2026-12-08T00:00:00.000Z",
    });
    // The retry starts at once, with no wait for the consumer: it clears the due time and returns the card to Ready.
    await t.heart.setCardStatus(project, card, "blocked");
    await t.heart.startDueRetries([project]);
    await t.heart.eventConsumers.idle();
    await until(() => corrections(t).length === 1);
    await t.heart.eventConsumers.idle();
    expect(["ready", "in_progress"]).toContain(cached(t)?.status);
    expect(cached(t)?.writeScope).toEqual(["src/**", TEST_FILE]);
    expect(corrections(t)).toHaveLength(1);
    expect(digestNotes(t)).toHaveLength(1);
  });
});

describe("criteria reconciliation of stops and spec cards", () => {
  it("escalates instead of widening the scope of a spec-backed card", async () => {
    const { t, notes } = await blockedCard([CRITERION], ["src/**"], "retry", undefined, {
      dir: "specs/001-albums",
      phase: "US1",
    });
    expect(cached(t)?.writeScope).toEqual(["src/**"]);
    expect(corrections(t)).toHaveLength(0);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("specs/001-albums");
  });

  it("leaves a card blocked by hand alone when an older stop's retry already ran", async () => {
    const { t, project, card, notes } = await blockedCard([CRITERION], ["src/**"]);
    await t.heart.startDueRetries([project]);
    await t.heart.eventConsumers.idle();
    // Later, blocked by hand: the old stop's record is still there, its retry long run.
    await new Promise((r) => setTimeout(r, 5));
    const now = Card.parse({ ...(cached(t) ?? card), writeScope: ["src/**"] });
    t.heart.cacheCard("app", now);
    await t.heart.setCardStatus(project, now, "blocked");
    await t.heart.eventConsumers.idle();
    expect(cached(t)?.status).toBe("blocked");
    expect(cached(t)?.writeScope).toEqual(["src/**"]);
    expect(corrections(t)).toHaveLength(1);
    expect(notes).toHaveLength(1);
  });
});

describe("contradiction detection", () => {
  it("reads a criterion with the word constructor without throwing", () => {
    expect(findContradiction(["The constructor rejects an empty name", "toString is called"])).toBeNull();
  });
});

describe("the corrected text", () => {
  it("keeps the criterion unchanged and only adds the test location to the scope", () => {
    const criterion = `Given X, when Y, then Z is refused (test in ${TEST_FILE})`;
    const r = reconcile({ repo: "web", writeScope: ["src/**"], acceptance: [criterion] }, PROTECTED);
    if (r.kind !== "extend") throw new Error("expected an extension");
    expect(r.scopeAfter).toEqual([...r.scopeBefore, TEST_FILE]);
    expect(r.criteria).toEqual([criterion]);
    const text = correctionText(r);
    expect(text).toContain(`- Criterion (before and after): ${criterion}`);
    // Besides the quoted criterion, the text only speaks of the location: the path and the two scopes.
    const rest = text.split("\n").filter((line) => line.startsWith("- ") && !line.includes("Criterion"));
    expect(rest).toEqual([
      "- Write scope before: `src/**`",
      `- Write scope after: \`src/**\`, \`${TEST_FILE}\``,
    ]);
  });

  it("finds test paths and no contradiction in plain criteria", () => {
    expect(testPathsOf(`runs ${TEST_FILE} and src/a.ts`)).toEqual([TEST_FILE]);
    expect(findContradiction(["it works", "the docs are updated"])).toBeNull();
  });
});
