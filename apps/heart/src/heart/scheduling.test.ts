import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";
import { parseScope } from "../scheduler/scope";
import { lines, text } from "../scheduler/scope-refresh-testing";
import { holder, planBatch, RESERVATION_MAX_MS } from "../scheduler/select";

afterEach(stopHeart);

describe("a card's write scope is refreshed whenever it starts (FIX-107)", () => {
  const isJudge = (o: StartOptions) => o.instructions.includes("You are the boros judge");
  const blockIt = `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({
    answers: [
      {
        id: "empty",
        verdict: "decide",
        choice: "Block the card until the head or the user gives it a new write scope",
        rationale: "nothing is left to change",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
      {
        id: "f1",
        verdict: "decide",
        choice: "Narrow to: src/big/alpha.ts",
        rationale: "the card changes alpha",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
    ],
  })}\n\`\`\``;

  /** A heart whose project merged a split of src/big.ts and a deletion of src/gone.ts after its card was planned. */
  async function plannedBeforeMerges(writeScope: string[]) {
    const fangTexts: string[] = [];
    let judged = 0;
    const t = setup({
      respond: (opts, input) => {
        if (isJudge(opts)) {
          judged++;
          return blockIt;
        }
        if (opts.level === "planner" || opts.level === "investigator") return "ok";
        fangTexts.push(`${opts.instructions}\n${input}`);
        return report("blocked");
      },
    });
    const write = (path: string, content: string) => {
      mkdirSync(dirname(join(t.code, path)), { recursive: true });
      writeFileSync(join(t.code, path), content);
    };
    write("src/big.ts", text(lines("alpha", 15), lines("beta", 15)));
    write("src/gone.ts", text(lines("gone", 10)));
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "init");
    const project = t.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("APP-1", { writeScope }),
      project: "app",
      status: "ready",
      createdAt: "2026-01-01T00:00:00Z",
    });
    await t.backend.createCard(project, card);
    rmSync(join(t.code, "src/big.ts"));
    rmSync(join(t.code, "src/gone.ts"));
    write("src/big/alpha.ts", text(lines("alpha", 15)));
    write("src/big/beta.ts", text(lines("beta", 15)));
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "split big.ts, delete gone.ts");
    return { ...t, project, fangTexts, judged: () => judged };
  }

  it("starts a card bitten by id on a project that is not eating with the successors, and says so on its log", async () => {
    const t = await plannedBeforeMerges(["src/big.ts", "src/gone.ts"]);

    // The card names none of the split's successors: it keeps src/big/** and the judge narrows it (HEART-114).
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.backend.cards.get("app/APP-1")?.writeScope.includes("src/big/alpha.ts") ?? false);
    expect(t.fangTexts).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/big/alpha.ts"]);

    // Decided, it starts at the next bite.
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.fangTexts.length > 0);

    expect(t.fangTexts[0]).toContain("src/big/alpha.ts");
    expect(t.fangTexts[0]).not.toContain("src/gone.ts");
    const log = t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    expect(log[0]).toContain("src/big.ts: moved by a merge to src/big/**");
    expect(log[0]).toContain("src/gone.ts: dropped, a merge deleted it with no successor");
    // The run ends (its fang reported blocked) before the heart stops, so it leaves no folder behind.
    await until(() => t.db.get("SELECT 1 FROM leases WHERE card_id = 'APP-1'") === undefined);
  });

  it("does not start a bitten card whose emptied scope the judge must decide", async () => {
    const t = await plannedBeforeMerges(["src/gone.ts"]);

    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.backend.cards.get("app/APP-1")?.status === "blocked");

    expect(t.judged()).toBe(1);
    expect(t.fangTexts).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/gone.ts"]);
  });
});

const ready = (id: string, writeScope: string[]) =>
  Card.parse({
    ...newCard(id, { writeScope }),
    project: "app",
    createdAt: "2026-12-09T00:00:00Z",
    status: "ready",
  });

/** X-1 runs on src/a.ts; OLD-1, aged, waits for it and reserves src/b.ts too; NEW-1 wants src/b.ts. */
function board() {
  let clock = new Date("2026-12-09T10:00:00.000Z");
  const t = setup({ replies: [] }, undefined, { now: () => clock });
  // Any overlap waits, so OLD-1 waits for X-1.
  t.settings.update({ scheduler: { sharedFileConcurrency: 1 } });
  const cards = [ready("OLD-1", ["src/a.ts", "src/b.ts"]), ready("NEW-1", ["src/b.ts"])];
  const round = (waitsOn?: Map<string, string[]>) => {
    const input = {
      ...t.heart.schedulingInput(cards),
      leased: [holder("X-1", [parseScope("src/a.ts", "web")])],
      waited: new Map([["OLD-1", 3]]),
      ...(waitsOn ? { waitsOn } : {}),
    };
    const plan = planBatch(input, 4);
    t.heart.scopeWaits.round("app", plan.waiting);
    t.heart.reservationRound("app", plan);
    return plan;
  };
  const later = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  const logs = (text: string) => t.logged.filter((l) => l.includes(text));
  return { ...t, cards, round, later, logs };
}

describe("reservations the scheduler gives up (FIX-110)", () => {
  it("releases a reservation held more than an hour, once, with a log line", () => {
    const t = board();
    expect(t.round().picked.map((c) => c.id)).toEqual([]);
    t.later(RESERVATION_MAX_MS);
    expect(t.round().picked.map((c) => c.id)).toEqual([]);
    expect(t.logs("released the reservation")).toEqual([]);

    t.later(1);
    t.round();
    expect(t.logs("released the reservation")).toEqual([
      "warn scheduler: released the reservation of OLD-1 in app, held more than an hour; other cards may take its files",
    ]);
    expect(t.heart.schedulingInput(t.cards).released).toEqual(new Set(["OLD-1"]));
    // Released, OLD-1 still waits for X-1: the release holds, and NEW-1 takes src/b.ts.
    const plan = t.round();
    expect(plan.picked.map((c) => c.id)).toEqual(["NEW-1"]);
    expect(plan.reserving).toEqual(new Set());
    expect(t.heart.schedulingInput(t.cards).released).toEqual(new Set(["OLD-1"]));
    expect(t.logs("released the reservation")).toHaveLength(1);
  });

  it("breaks a reservation cycle and logs it once", () => {
    const t = board();
    // X-1 waits on a fix that waits on NEW-1: OLD-1's reservation would never clear.
    const waits = new Map([
      ["X-1", ["FIX-9"]],
      ["FIX-9", ["NEW-1"]],
    ]);
    expect(t.round(waits).picked.map((c) => c.id)).toEqual(["NEW-1"]);
    t.round(waits);
    expect(t.logs("reservation cycle")).toEqual([
      "warn scheduler: broke a reservation cycle in app: OLD-1 waits for X-1, which waits on NEW-1; NEW-1 takes the reserved files",
    ]);
  });
});
