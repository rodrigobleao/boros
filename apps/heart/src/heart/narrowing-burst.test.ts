import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { type JudgeAsk, NARROW_INSTRUCTIONS } from "../judge/judge";
import { fakeHistory } from "../scheduler/scope-refresh-testing";
import type { JudgeAnswer } from "../sessions/protocol";
import { useScopeHistory } from "./card-changes";

afterEach(stopHeart);

const MODULES = ["billing", "carts", "orders", "payments", "refunds", "taxes"];
const FILES = MODULES.map((m) => `src/mod/${m}.ts`);

const judgement = (answers: unknown[]) => `\`\`\`boros-judgement\n${JSON.stringify({ answers })}\n\`\`\``;

/**
 * The burst of 2026-12-11 (FIX-234): after a quota reset, 25 Ready cards whose `src/mod/**` other Ready cards also
 * write each opened an Opus judge at once to narrow it. A heart with those 25 cards, its narrowings held until
 * `release`.
 */
function burst() {
  const inputs: string[] = [];
  const judges: string[] = [];
  const t = setup({
    respond: (opts, input) => {
      if (opts.instructions.includes(NARROW_INSTRUCTIONS)) {
        inputs.push(input);
        const id = /^### Question (\S+)/m.exec(input)?.[1] ?? "f1";
        const n = Number(/Narrow APP-(\d+)/.exec(input)?.[1] ?? 0);
        return judgement([
          {
            id,
            verdict: "decide",
            choice: `Narrow to: ${FILES[n % FILES.length]}`,
            rationale: "the card changes that module",
            confidence: "high",
            reversalCost: "low",
            door: "two-way",
          },
        ]);
      }
      if (opts.instructions.includes("You are the boros judge")) judges.push(input);
      if (opts.level === "planner" || opts.level === "investigator") return "ok";
      return report("blocked");
    },
  });
  // Every module is tracked in the project's checkout, each with a first line the narrowing reads.
  mkdirSync(join(t.code, "src/mod"), { recursive: true });
  for (const m of MODULES)
    writeFileSync(join(t.code, `src/mod/${m}.ts`), `// The ${m} module.\nexport {};\n`);
  execFileSync("git", ["add", "-A"], { cwd: t.code });
  execFileSync("git", ["commit", "-qm", "modules"], { cwd: t.code });
  // No merge since the cards were planned: the default branch's history is read without git.
  useScopeHistory(t.heart, async () => fakeHistory({}));
  t.settings.update({
    roles: { scope: [{ runtime: "fake", tier: "standard" }] },
    // Every card may share the folder: the tick starts maxAgents of them at once, as on that day.
    scheduler: { sharedFileConcurrency: 32 },
  });

  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let running = 0;
  let most = 0;
  const asked: string[] = [];
  const narrow = t.heart.judge.narrow.bind(t.heart.judge);
  t.heart.judge.narrow = async (ask: JudgeAsk): Promise<JudgeAnswer[]> => {
    asked.push(ask.card?.id ?? "");
    running++;
    most = Math.max(most, running);
    try {
      await gate;
      return await narrow(ask);
    } finally {
      running--;
    }
  };
  const project = t.heart.projects.get("app");
  if (!project) throw new Error("no project");
  return {
    ...t,
    project,
    inputs,
    judges,
    release,
    asked: () => asked.length,
    askedFor: () => [...asked],
    most: () => most,
    async put(n: number) {
      for (let i = 1; i <= n; i++)
        await t.backend.createCard(
          project,
          Card.parse({
            ...newCard(`APP-${i}`, { title: `Task number ${i}`, writeScope: ["src/mod/**"] }),
            project: "app",
            status: "ready",
            createdAt: "2026-01-01T00:00:00Z",
          }),
        );
    },
  };
}

describe("scope narrowings after a quota reset (FIX-234)", () => {
  it("narrows 25 contested Ready cards at most scopeNarrowings at a time, on the cheap scope route", async () => {
    const t = burst();
    await t.put(25);
    const limit = t.settings.get().scheduler.scopeNarrowings;
    expect(limit).toBe(2);

    // The tick's pass over the whole Ready list opens no session: it only records the folders.
    await t.heart.refreshScopes(t.project, await t.heart.cards(t.project));
    expect(t.asked()).toBe(0);

    // The eat starts the cards the scheduler picks; their narrowings wait their turn for a slot.
    await t.heart.command("app", "eat");
    // Every card the tick picked has reached its narrowing (or its start) once no launch is under way.
    await until(() => t.asked() >= limit && t.heart.running.size === 0, 10_000);
    const queued = t.heart.scopeRefresher().narrowings();
    expect(queued.running).toBe(limit);
    // Only the next cards the scheduler picks are asked about, never the whole Ready list.
    expect(queued.waiting).toBeLessThanOrEqual(limit);
    expect(t.asked()).toBe(limit);

    // As each narrowing ends the scheduler picks again: several rounds of narrowings, never more than limit at once.
    t.release();
    // The heart's loop runs, as it does in production: a narrowing that ends wakes it for the next picks.
    t.heart.start(20);
    await until(() => t.asked() >= 4 * limit, 45_000);
    await t.heart.command("app", "bask");
    const done = () => t.heart.scopeRefresher().narrowings();
    await until(() => done().running === 0 && done().waiting === 0, 10_000);
    expect(t.most()).toBeLessThanOrEqual(limit);
    const asked = t.askedFor();
    expect(new Set(asked).size).toBe(asked.length);

    // Every narrowing ran on the scope role, never as a judge, without inspector tools or the project's checkout.
    const rows = t.db.all<{ role: string }>("SELECT role FROM sessions WHERE title LIKE 'Narrow %'");
    expect(rows).toHaveLength(asked.length);
    expect(rows.every((r) => r.role === "scope")).toBe(true);
    expect(t.judges).toEqual([]);
    const sessions = t.fake.sessions.filter((s) => s.instructions.includes(NARROW_INSTRUCTIONS));
    expect(sessions).toHaveLength(asked.length);
    expect(sessions.every((s) => s.inspector === undefined && s.cwd !== t.code)).toBe(true);
    // What it reads of the files is the first lines its question quotes.
    expect(t.inputs[0]).toContain("#### src/mod/orders.ts");
    expect(t.inputs[0]).toContain("// The orders module.");
    for (const id of asked) {
      const n = Number(id.slice(4));
      expect(t.backend.cards.get(`app/${id}`)?.writeScope).toEqual([FILES[n % FILES.length]]);
    }
  });
});

describe("a scope narrowing the cheap model leaves unanswered (FIX-234)", () => {
  it("is decided by the judge instead", async () => {
    const decided = {
      id: "f1",
      verdict: "decide",
      choice: "Narrow to: src/mod/orders.ts",
      rationale: "the card changes orders",
      confidence: "high",
      reversalCost: "low",
      door: "two-way",
    };
    let narrowSessions = 0;
    const t = setup({
      respond: (opts) => {
        if (opts.instructions.includes(NARROW_INSTRUCTIONS)) {
          narrowSessions++;
          return "I cannot tell.";
        }
        if (opts.instructions.includes("You are the boros judge")) return judgement([decided]);
        return "ok";
      },
    });
    t.settings.update({ roles: { scope: [{ runtime: "fake", tier: "standard" }] } });
    const project = t.heart.projects.get("app");
    if (!project) throw new Error("no project");
    const card = Card.parse({
      ...newCard("APP-1", { title: "Change the orders", writeScope: ["src/mod/**"] }),
      project: "app",
      status: "ready",
      createdAt: "2026-01-01T00:00:00Z",
    });

    const answers = await t.heart.judge.narrow({
      project,
      card,
      risk: card.risk,
      questions: [
        {
          id: "f1",
          text: "Which files of src/mod/** does the card need?",
          options: ["Narrow to: src/mod/orders.ts", "Keep src/mod/**"],
          kind: "write-scope",
        },
      ],
    });

    expect(narrowSessions).toBeGreaterThan(0);
    expect(answers).toEqual([
      expect.objectContaining({ id: "f1", verdict: "decide", choice: decided.choice }),
    ]);
  });
});
