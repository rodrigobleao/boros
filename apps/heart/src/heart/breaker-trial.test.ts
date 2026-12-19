/** A half-open breaker's try that cannot pass, and the FIX card for its failing test, through the heart (FIX-265). */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { testFixDraft } from "../safety/breaker-diagnosis";
import { trialFate } from "./breaker-trial";

afterEach(stopHeart);

const TEST =
  "src/heart/quota-reset-boundary.test.ts > a quota refusal at the moment the window resets (FIX-253) > retries a refusal right after a usage.reset a minute later";
const MIN = 60_000;

/**
 * 2026-12-12: the same test failed on two cards and the breaker opened, diagnosed with FIX-263 filed for the test;
 * after the cool-down FIX-211 started as the half-open try and stayed in review, red on that same test.
 */
async function incident() {
  let now = Date.parse("2026-12-12T10:00:00Z");
  const t = setup(
    {
      respond: (o) => (o.level === "investigator" ? approve : report("done", { lessons: [] })),
      writes: (o): Record<string, string> => {
        const file = join(o.cwd, "src/heart/quota-reset-boundary.test.ts");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "// fixed\n");
        return {};
      },
    },
    undefined,
    { now: () => new Date(now) },
  );
  const later = (ms: number) => {
    now += ms;
  };
  const project = t.heart.projects.get("app");
  const create = (card: Omit<Card, "id" | "createdAt"> & { id: string }) =>
    t.backend.createCard(project, Card.parse({ ...card, createdAt: new Date(now).toISOString() }));
  for (const id of ["X-1", "X-2"])
    t.heart.safety.verdict(
      "app",
      { id, repo: "web", writeScope: ["src/heart/**"] },
      { kind: "code", failing: [TEST], signature: TEST, startedAt: null, named: "tests" },
    );
  const breakers = t.heart.safety.breakers;
  const fix = await create({
    ...testFixDraft({ project: "app", repo: "web", test: TEST, cards: ["X-1", "X-2"], sha: "a".repeat(40) }),
    id: "FIX-263",
  });
  breakers.diagnosed(
    "app",
    breakers.view("app").openedAt ?? "",
    {
      kind: "same_test",
      summary: `Diagnosis: ${TEST} fails on 2 cards`,
      action: "Action: FIX-263 fixes the test",
    },
    null,
  );
  await create(
    Card.parse({
      ...newCard("FIX-211", { type: "fix", writeScope: ["src/heart/**"] }),
      project: "app",
      status: "review",
      createdAt: new Date(now).toISOString(),
    }),
  );
  await create(
    Card.parse({
      ...newCard("APP-5", { title: "Another card", writeScope: ["src/heart/**"] }),
      project: "app",
      status: "ready",
      createdAt: new Date(now).toISOString(),
    }),
  );
  await t.heart.cards(project);
  later(30 * MIN);
  t.heart.safety.started("app", "FIX-211");
  expect(breakers.view("app")).toMatchObject({ state: "half_open", trial: "FIX-211" });
  // Its review CI is red on the breaker's failing test.
  t.heart.safety.verdict(
    "app",
    { id: "FIX-211", repo: "web" },
    { kind: "code", failing: [TEST], signature: TEST, startedAt: null, named: "tests" },
  );
  const card = (id: string) => {
    const c = t.backend.cards.get(`app/${id}`);
    if (!c) throw new Error(`no ${id}`);
    return c;
  };
  return { ...t, later, card, fix };
}

describe("a half-open breaker whose try cannot pass (FIX-265)", () => {
  it("counts the try red on the failing signature as failed after the bound, freeing the try", async () => {
    const t = await incident();
    t.later(30 * MIN - 1);
    expect(t.heart.safety.breakers.view("app")).toMatchObject({ state: "half_open", trial: "FIX-211" });
    t.later(1);
    await t.heart.tick();
    expect(t.heart.safety.breakers.view("app")).toMatchObject({ state: "open", trial: null });
    expect(t.heart.notifier.list().some((n) => n.title === "app: circuit breaker opened")).toBe(true);
  });

  it("starts the bitten FIX card filed for the failing test while FIX-211 is the try", async () => {
    const t = await incident();
    expect(t.heart.cardHold("app", t.card("FIX-263"))).toBeNull();
    await t.heart.command("app", "bite", "FIX-263");
    // The bite path defers it behind the project-wide hold; the next tick starts the deferred card (startQueued).
    await t.heart.tick();
    await until(() => t.card("FIX-263").status === "done");
    expect(t.card("FIX-263").status).toBe("done");
    expect(t.heart.safety.breakers.view("app").trial).toBe("FIX-211");
  });

  it("names the half-open try in cardHold when it holds a card", async () => {
    const t = await incident();
    expect(t.heart.cardHold("app", t.card("APP-5"))).toMatch(
      /^circuit breaker: its circuit breaker is half-open: FIX-211 is its one try, red on src\/heart\/quota-reset-boundary\.test\.ts/,
    );
  });
});

/**
 * 2026-12-18: boros#1412 was the half-open try and ended done 'already satisfied' at 21:45Z without a merge; the
 * breaker stayed half-open naming it (boros#1428). A red main opens the breaker half-open at once.
 */
async function halfOpenTry() {
  const now = Date.parse("2026-12-18T21:00:00Z");
  const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, {
    now: () => new Date(now),
  });
  const project = t.heart.projects.get("app");
  const create = (id: string) =>
    t.backend.createCard(
      project,
      Card.parse({
        ...newCard(id, { title: `Card ${id}`, writeScope: [`src/${id}/**`] }),
        project: "app",
        status: "in_progress",
        createdAt: new Date(now).toISOString(),
      }),
    );
  const trial = await create("APP-12");
  await create("APP-13");
  await t.heart.cards(project);
  // The listing's own board.listed is consumed before the try changes: only the change under test settles it.
  await t.heart.eventConsumers.idle();
  // main.red is told once main's health records the incident: a red main's breaker closes when it reads none (boros#1451).
  const at = new Date(now).toISOString();
  t.heart.mainHealth.set("app", "app", {
    phase: "red",
    sha: "a".repeat(40),
    head: "a".repeat(40),
    lastGreen: null,
    since: at,
    openedAt: at,
    failure: { summary: "a test fails", details: "" },
    fixCard: "APP-12",
    revert: null,
    notified: true,
  });
  t.heart.safety.mainRed("app", "main is red");
  t.heart.safety.started("app", "APP-12");
  expect(t.heart.safety.breakers.view("app")).toMatchObject({ state: "half_open", trial: "APP-12" });
  const notes = () =>
    t.db.all<{ title: string; detail: string }>(
      "SELECT title, detail FROM digest_items WHERE project = 'app' AND kind = 'note' ORDER BY rowid",
    );
  /** The breaker as stored: read without view(), which settles nothing but could hide what the heart did. */
  const stored = (): Record<string, unknown> => JSON.parse(t.db.kvGet("safety.breaker.app") ?? "{}");
  /** Run `change` with the event log's consumers stopped, so the breaker never hears of it (a missed event). */
  const missEvents = async (change: () => Promise<void>) => {
    await t.heart.eventConsumers.idle();
    t.heart.eventConsumers.stop();
    await change();
  };
  return { ...t, project, trial, notes, stored, missEvents };
}

describe("a half-open try that ends without a merge (boros#1428)", () => {
  it("closes the breaker when the try is done already satisfied, and the digest names why", async () => {
    const t = await halfOpenTry();
    await t.heart.setCardStatus(t.project, t.trial, "done", { merged: false });
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ openedAt: null, trial: null });
    expect(t.notes().at(-1)).toEqual({
      title: "Circuit breaker closed",
      detail: "APP-12, its half-open try, ended done with no merge of it recorded. Cards start again.",
    });
  });

  it("closes the breaker when the running try is closed as done, its run cancelled first", async () => {
    const t = await halfOpenTry();
    await t.heart.setCardStatus(t.project, t.trial, "cancelled");
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ trial: null, freed: ["APP-12"] });
    await t.heart.setCardStatus(t.project, t.trial, "done", { merged: false });
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ openedAt: null });
    expect(t.notes().at(-1)?.detail).toBe(
      "APP-12, its half-open try, ended done with no merge of it recorded. Cards start again.",
    );
  });

  it("closes the breaker when the try closed as done ends after another card took the try", async () => {
    const t = await halfOpenTry();
    await t.heart.setCardStatus(t.project, t.trial, "cancelled");
    await t.heart.eventConsumers.idle();
    // The cancelled run's end starts the next card before the closed card's done is recorded.
    t.heart.safety.started("app", "APP-13");
    expect(t.stored()).toMatchObject({ trial: "APP-13", freed: ["APP-12"] });
    await t.heart.setCardStatus(t.project, t.trial, "done", { merged: false });
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ openedAt: null, trial: null });
    expect(t.notes().at(-1)?.detail).toBe(
      "APP-12, its half-open try, ended done with no merge of it recorded. Cards start again.",
    );
  });

  it("closes the breaker when the first try closed as done ends after a second try was cancelled too", async () => {
    const t = await halfOpenTry();
    await t.heart.setCardStatus(t.project, t.trial, "cancelled");
    await t.heart.eventConsumers.idle();
    t.heart.safety.started("app", "APP-13");
    const second = t.heart.cachedCard("app", "APP-13");
    if (!second) throw new Error("no APP-13");
    await t.heart.setCardStatus(t.project, second, "cancelled");
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ trial: null, freed: ["APP-12", "APP-13"] });
    await t.heart.setCardStatus(t.project, t.trial, "done", { merged: false });
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ openedAt: null });
  });

  it("records the closing note once the digest takes it, when its first write fails", async () => {
    const t = await halfOpenTry();
    const record = t.heart.digest.recordNote.bind(t.heart.digest);
    let failures = 1;
    t.heart.digest.recordNote = (project, note) => {
      if (note.title === "Circuit breaker closed" && failures-- > 0) throw new Error("disk I/O error");
      record(project, note);
    };
    await t.heart.setCardStatus(t.project, t.trial, "done", { merged: false });
    await until(() => t.notes().some((n) => n.title === "Circuit breaker closed"));
    expect(t.stored()).toMatchObject({ openedAt: null });
    expect(t.notes().filter((n) => n.title === "Circuit breaker closed")).toHaveLength(1);
  });

  it("names the merge as the reason when the try seen done on the board has its merge in the log", async () => {
    const t = await halfOpenTry();
    await t.missEvents(async () => {
      t.heart.events.append({
        kind: "card.merged",
        project: "app",
        card: "APP-12",
        actor: "heart",
        data: { pr: 7 },
      });
      await t.backend.setStatus(t.project, t.trial, "done");
      t.heart.replaceCards(t.project, await t.backend.listCards(t.project));
    });
    await t.heart.tick();
    expect(t.stored()).toMatchObject({ openedAt: null });
    expect(t.notes().at(-1)?.detail).toBe("APP-12, its half-open try, merged. Cards start again.");
  });

  it("closes the breaker on the try's done while the project's board was never listed", async () => {
    const t = await halfOpenTry();
    t.db.run("DELETE FROM kv WHERE key = ?", "cards-listed:app");
    await t.heart.setCardStatus(t.project, t.trial, "done", { merged: false });
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ openedAt: null, trial: null });
  });

  it("reads a try missing from the cache as unknown until the project's board is listed", async () => {
    const t = await halfOpenTry();
    t.db.run("DELETE FROM cards WHERE project = 'app' AND id = 'APP-12'");
    expect(trialFate(t.heart, "app", "APP-12")).toBe("ended");
    t.db.run("DELETE FROM kv WHERE key = ?", "cards-listed:app");
    expect(trialFate(t.heart, "app", "APP-12")).toBe("unknown");
    expect(trialFate(t.heart, "app", "APP-13")).toBe("live");
  });

  it("frees the try when it is cancelled", async () => {
    const t = await halfOpenTry();
    await t.heart.setCardStatus(t.project, t.trial, "cancelled");
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ openedAt: expect.any(String), trial: null });
  });

  it("frees the try when its issue is closed on GitHub as not planned", async () => {
    const t = await halfOpenTry();
    await t.backend.setStatus(t.project, t.trial, "cancelled");
    t.heart.replaceCards(t.project, await t.backend.listCards(t.project));
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ openedAt: expect.any(String), trial: null });
  });

  it("frees the try when it is deleted from the board", async () => {
    const t = await halfOpenTry();
    t.backend.cards.delete("app/APP-12");
    t.heart.replaceCards(t.project, await t.backend.listCards(t.project));
    await t.heart.eventConsumers.idle();
    expect(t.stored()).toMatchObject({ openedAt: expect.any(String), trial: null });
  });

  it("closes the breaker at the tick when the try's done event was missed", async () => {
    const t = await halfOpenTry();
    await t.missEvents(async () => {
      await t.backend.setStatus(t.project, t.trial, "done");
      t.heart.replaceCards(t.project, await t.backend.listCards(t.project));
    });
    expect(t.heart.cachedCard("app", "APP-12")?.status).toBe("done");
    expect(t.stored()).toMatchObject({ trial: "APP-12" });
    await t.heart.tick();
    expect(t.stored()).toMatchObject({ openedAt: null });
  });

  it("frees the try at the tick when its deletion from the board was missed", async () => {
    const t = await halfOpenTry();
    await t.missEvents(async () => {
      t.backend.cards.delete("app/APP-12");
      t.heart.replaceCards(t.project, await t.backend.listCards(t.project));
    });
    expect(t.stored()).toMatchObject({ trial: "APP-12" });
    await t.heart.tick();
    expect(t.stored()).toMatchObject({ openedAt: expect.any(String), trial: null });
  });
});
