import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { StartOptions } from "../runtimes/types";
import { lines, text } from "../scheduler/scope-refresh-testing";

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

    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.fangTexts.length > 0);

    expect(t.fangTexts[0]).toContain("src/big/alpha.ts");
    expect(t.fangTexts[0]).not.toContain("src/gone.ts");
    const log = t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    expect(log[0]).toContain("src/big.ts: moved by a merge to src/big/alpha.ts, src/big/beta.ts");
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
