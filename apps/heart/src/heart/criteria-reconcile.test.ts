import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { correctionText, findContradiction, reconcile, testPathsOf } from "./criteria-reconcile";

afterEach(stopHeart);

const PROTECTED = [".claude/**"];
const TEST_FILE = "apps/heart/src/routing/plain.test.ts";

async function blockedCard(acceptance: string[], writeScope: string[]) {
  const t = setup({ respond: () => report("done") });
  const notes: string[] = [];
  t.heart.noteForHead = (_project, note) => {
    notes.push(note);
  };
  const project = t.heart.projects.get("app");
  const card = Card.parse({
    ...newCard("APP-1", { acceptance, writeScope }),
    project: "app",
    createdAt: "2026-12-08T00:00:00Z",
    status: "ready",
  });
  await t.backend.createCard(project, card);
  await t.heart.boardCards(project);
  await t.heart.setCardStatus(project, card, "blocked");
  await t.heart.eventConsumers.idle();
  return { t, project, card, notes };
}

const status = (t: Awaited<ReturnType<typeof blockedCard>>["t"]) =>
  t.heart.cachedCard("app", "APP-1")?.status;

describe("criteria reconciliation", () => {
  it("adds only the exact test path to the write scope and returns the card to Ready", async () => {
    const criterion = `Given an AI setup with a missing routing row, when it is saved, then the save is refused (test in ${TEST_FILE})`;
    const { t } = await blockedCard([criterion], ["src/**"]);
    await t.heart.eventConsumers.idle();
    const card = t.heart.cachedCard("app", "APP-1");
    expect(card?.writeScope).toEqual(["src/**", TEST_FILE]);
    expect(card?.status).toBe("ready");
    const comment = t.backend.comments.find((c) => c.card === "APP-1")?.body ?? "";
    expect(comment).toContain("Write scope before: `src/**`");
    expect(comment).toContain(`Write scope after: \`src/**\`, \`${TEST_FILE}\``);
    const note = t.db.all<{ detail: string }>(
      "SELECT detail FROM digest_items WHERE ref LIKE 'criteria-reconcile:%'",
    );
    expect(note).toHaveLength(1);
    expect(note[0]?.detail).toContain(`Added \`${TEST_FILE}\`.`);
    expect(note[0]?.detail).toContain("Scope before: src/**.");
    expect(note[0]?.detail).toContain(`Scope after: src/**, ${TEST_FILE}.`);
    expect(note[0]?.detail).toContain("Given an AI setup with a missing routing row");
  });

  it("changes nothing and escalates once for two criteria that assert opposite outcomes", async () => {
    const { t, notes } = await blockedCard(
      ["The login endpoint accepts an expired token", "The login endpoint rejects an expired token"],
      ["src/**"],
    );
    expect(status(t)).toBe("blocked");
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope).toEqual(["src/**"]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("accepts an expired token");
    expect(notes[0]).toContain("rejects an expired token");
  });

  it("does not apply a correction that touches a protected path and escalates", async () => {
    const path = ".claude/rules/lessons/general.test.ts";
    const { t, notes } = await blockedCard([`It is covered by a test in ${path}`], ["src/**"]);
    expect(status(t)).toBe("blocked");
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope).toEqual(["src/**"]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("protected");
    expect(
      reconcile({ repo: "web", writeScope: [], acceptance: ["x brain/constitution.test.ts"] }, PROTECTED)
        .kind,
    ).toBe("protected");
    expect(
      reconcile({ repo: "web", writeScope: [], acceptance: ["see docs/adr/0001-x.test.md"] }, PROTECTED).kind,
    ).toBe("protected");
  });

  it("records at most one correction when the same event is consumed twice", async () => {
    const { t } = await blockedCard([`A test in ${TEST_FILE} proves it`], ["src/**"]);
    t.heart.eventConsumers.rewind("criteria-reconcile");
    await t.heart.eventConsumers.idle();
    await t.heart.eventConsumers.idle();
    expect(t.backend.comments.filter((c) => c.body.includes("reconciled"))).toHaveLength(1);
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope).toEqual(["src/**", TEST_FILE]);
    expect(t.db.all("SELECT 1 FROM digest_items WHERE ref LIKE 'criteria-reconcile:%'")).toHaveLength(1);
  });
});

describe("criteria reconciliation recovery", () => {
  it("keeps a card blocked when its stop forbids an automatic retry", async () => {
    const t = setup({ respond: () => report("done") });
    const project = t.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("APP-1", { acceptance: [`A test in ${TEST_FILE} proves it`], writeScope: ["src/**"] }),
      project: "app",
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
    });
    await t.backend.createCard(project, card);
    await t.heart.boardCards(project);
    t.heart.recovery.record("app", "APP-1", "budget_exhausted", "budget used up", {
      kind: "digest",
      why: "no retry",
    });
    await t.heart.setCardStatus(project, card, "blocked");
    await t.heart.eventConsumers.idle();
    expect(t.heart.cachedCard("app", "APP-1")?.status).toBe("blocked");
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope).toEqual(["src/**"]);
  });

  it("finishes the correction when the comment failed the first time", async () => {
    const t = setup({ respond: () => report("done") });
    const project = t.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("APP-1", { acceptance: [`A test in ${TEST_FILE} proves it`], writeScope: ["src/**"] }),
      project: "app",
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
    });
    await t.backend.createCard(project, card);
    await t.heart.boardCards(project);
    const original = t.backend.comment.bind(t.backend);
    let failures = 1;
    t.backend.comment = async (...args: Parameters<typeof original>) => {
      if (failures-- > 0) throw new Error("GitHub is down");
      return original(...args);
    };
    await t.heart.setCardStatus(project, card, "blocked");
    await t.heart.eventConsumers.idle();
    expect(t.heart.cachedCard("app", "APP-1")?.status).toBe("blocked");
    // The consumer retries the same event by itself.
    await until(() => t.heart.cachedCard("app", "APP-1")?.status === "ready");
    await t.heart.eventConsumers.idle();
    expect(t.backend.comments.filter((c) => c.body.includes("reconciled"))).toHaveLength(1);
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
    expect(r.criterion).toBe(criterion);
    expect(correctionText(r)).toContain(`Criterion (before and after): ${criterion}`);
  });

  it("finds test paths and no contradiction in plain criteria", () => {
    expect(testPathsOf(`runs ${TEST_FILE} and src/a.ts`)).toEqual([TEST_FILE]);
    expect(findContradiction(["it works", "the docs are updated"])).toBeNull();
  });
});
