/** A half-open breaker's try that cannot pass, and the FIX card for its failing test, through the heart (FIX-265). */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { testFixDraft } from "../safety/breaker-diagnosis";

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
