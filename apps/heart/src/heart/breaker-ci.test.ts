/** The circuit breaker reads the CI classifier's verdicts and a red main through the heart (FIX-248). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { type CiInspection, inspectionFrom } from "../ci/classify";

afterEach(stopHeart);

/** A recorded GitHub answer about a commit's CI (test/fixtures/ci). */
const recorded = (name: string): CiInspection =>
  inspectionFrom(
    JSON.parse(readFileSync(join(import.meta.dirname, `../../test/fixtures/ci/${name}.json`), "utf8")),
  );

const BRANCH = "feat/APP-1-card-app-1";

/** A heart whose head files APP-1 and whose fang and reviewer finish at once. */
const oneCard = () =>
  setup(
    {
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done", { lessons: [] }),
      writes: { "src/feature.ts": "export const feature = 1;\n" },
    },
    undefined,
    { ciProbeMs: 0 },
  );

describe("the circuit breaker and the CI classifier (FIX-248)", () => {
  it("counts a card's red CI that the classifier calls a code failure", async () => {
    const t = oneCard();
    t.backend.checkStates = ["failure"];
    t.backend.ciRecords.set(BRANCH, recorded("code"));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.backend.cards.get("app/APP-1")?.status === "blocked");
    expect(t.heart.safety.breakers.counted("app")).toEqual(["APP-1"]);
    expect(t.heart.safety.breakers.view("app").state).toBe("closed");
  });

  it("never counts a card's red CI that the classifier calls infrastructure", async () => {
    const t = oneCard();
    t.backend.checkStates = ["failure"];
    t.backend.ciRecords.set(BRANCH, recorded("billing"));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.ciHealth.waiting("app/APP-1"));
    expect(t.heart.safety.breakers.counted("app")).toEqual([]);
  });

  it("opens the breaker when main turns red, half-open for the critical fix", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    // main.red is told once main's health records the incident: a red main's breaker closes when it reads none (boros#1451).
    const at = new Date().toISOString();
    t.heart.mainHealth.set("app", "web", {
      phase: "red",
      sha: "abc1234".padEnd(40, "0"),
      head: "abc1234".padEnd(40, "0"),
      lastGreen: null,
      since: at,
      openedAt: at,
      failure: { summary: "a test fails", details: "" },
      fixCard: null,
      revert: null,
      notified: true,
    });
    t.heart.notify("main.red", "Main is red: app/web", "CI fails at abc1234.", "/p/app/board");
    expect(t.heart.safety.breakers.view("app")).toMatchObject({
      state: "half_open",
      cause: "Main is red: app/web",
    });
    expect(t.heart.notifier.list().some((n) => n.event === "breaker.opened")).toBe(true);
  });
});
