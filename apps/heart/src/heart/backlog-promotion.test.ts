import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

/** A heart whose project `app` holds these cards (Ready unless given), each with a write scope of its own. */
async function seeded(cards: Array<Partial<Card> & { id: string }>, wavePromoteAt = 3) {
  const fangs: string[] = [];
  const t = setup({
    respond: (opts) => {
      if (opts.level === "planner" || opts.level === "investigator") return "ok";
      return "working";
    },
    // Every fang keeps working until the test ends: a card that started is still running.
    hang: (opts) => {
      if (opts.level === "planner" || opts.level === "investigator") return false;
      const id = /(APP-\d+)/.exec(opts.cwd ?? "")?.[1];
      if (id && !fangs.includes(id)) fangs.push(id);
      return true;
    },
  });
  t.settings.update({ scheduler: { wavePromoteAt } });
  const project = t.heart.projects.get("app");
  for (const [i, c] of cards.entries())
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(c.id),
        writeScope: [`src/${c.id}/**`],
        project: "app",
        status: "ready",
        createdAt: `2026-12-0${i + 1}T00:00:00Z`,
        ...c,
      }),
    );
  const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
  return { ...t, project, fangs, status };
}

describe("backlog cards a Ready card depends on (HEART-148)", () => {
  it("an eat with only such cards ends with the dependency running, not with the eat finished", async () => {
    const t = await seeded(
      [
        { id: "APP-1", dependsOn: ["APP-2"] },
        { id: "APP-2", status: "backlog", backlog: "near-term", dependsOn: ["APP-3"] },
        // A long-term dependency is never promoted (ADR 0109): scheduling.test.ts covers that lane.
        { id: "APP-3", status: "backlog", backlog: "near-term" },
      ],
      0,
    );
    await t.heart.command("app", "eat");
    await until(() => t.fangs.length > 0);
    expect(t.status("APP-2")).toBe("ready");
    expect(t.status("APP-3")).not.toBe("backlog");
    expect(t.fangs).toEqual(["APP-3"]);
    expect(t.heart.economy.eatState("app").state).toBe("eating");
    for (const id of ["APP-2", "APP-3"])
      expect(
        t.backend.comments.some((c) => c.card === id && c.body.includes("APP-1 is Ready and depends on it")),
      ).toBe(true);
    const audited = t.heart.undoLog.list("app").map((e) => [e.card, e.action]);
    expect(audited).toEqual(
      expect.arrayContaining([
        ["APP-2", "promote_card"],
        ["APP-3", "promote_card"],
      ]),
    );
  });

  it("never promotes a cancelled dependency's backlog and reports a cycle once", async () => {
    const t = await seeded(
      [
        { id: "APP-1", dependsOn: ["APP-2", "APP-3"] },
        { id: "APP-2", status: "cancelled", dependsOn: ["APP-5"] },
        { id: "APP-3", status: "backlog", backlog: "near-term", dependsOn: ["APP-4"] },
        { id: "APP-4", status: "backlog", backlog: "near-term", dependsOn: ["APP-3"] },
        { id: "APP-5", status: "backlog", backlog: "near-term" },
      ],
      0,
    );
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    for (const id of ["APP-3", "APP-4", "APP-5"]) expect(t.status(id)).toBe("backlog");
    expect(t.logged.filter((l) => l.includes("APP-3 → APP-4 → APP-3"))).toHaveLength(1);
  });
});

describe("delivery waves (HEART-148, ADR 0066)", () => {
  it("promotes the next milestone's near-term backlog when the lowest is nearly done, one wave at a time", async () => {
    // The v0.3 cards are already running elsewhere: open, and never started by this heart.
    const t = await seeded([
      { id: "APP-1", version: "v0.3", status: "in_progress" },
      { id: "APP-2", version: "v0.3", status: "in_progress" },
      { id: "APP-3", version: "v0.3", status: "in_progress" },
      { id: "APP-4", version: "v0.4", status: "backlog", backlog: "near-term" },
      { id: "APP-5", version: "v0.4", status: "backlog", backlog: "long-term" },
      { id: "APP-6", version: "v0.5", status: "backlog", backlog: "near-term" },
    ]);
    // Promotion follows eating projects: each round eats again, as an eat with nothing to start ends.
    const round = async () => {
      t.heart.economy.setEat("app", "eating", null);
      await t.heart.tick();
    };
    const finish = (id: string) =>
      t.backend.setStatus(t.project, t.backend.cards.get(`app/${id}`) as Card, "done");
    await round();
    expect(t.status("APP-4")).toBe("backlog");

    await finish("APP-1");
    await round();
    expect(t.status("APP-4")).not.toBe("backlog");
    expect(t.status("APP-5")).toBe("backlog");
    expect(t.status("APP-6")).toBe("backlog");
    expect(t.backend.comments.some((c) => c.card === "APP-4" && c.body.includes("v0.4 wave"))).toBe(true);

    await round();
    expect(t.status("APP-6")).toBe("backlog");
    await finish("APP-2");
    await finish("APP-3");
    await round();
    expect(t.status("APP-6")).not.toBe("backlog");
    expect(t.status("APP-5")).toBe("backlog");
  });
});

describe("a backlog dependency above the scope cap (FIX-225)", () => {
  const wide = Array.from({ length: 4 }, (_, i) => `src/wide/f${i}.ts`);
  const pieces = {
    pieces: [
      { title: "One", acceptance: ["a"], writeScope: wide.slice(0, 2) },
      { title: "Two", acceptance: ["b"], writeScope: wide.slice(2) },
    ],
  };
  async function wideSeed(answer: string, asked: string[] = [], dependency: Partial<Card> = {}) {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "investigator") {
          asked.push(opts.cwd ?? "");
          return answer;
        }
        if (opts.level === "planner") return "ok";
        return "working";
      },
      hang: (opts) => opts.level !== "planner" && opts.level !== "investigator",
    });
    t.settings.update({ scheduler: { wavePromoteAt: 0, scopeCap: 2 } });
    const project = t.heart.projects.get("app");
    const make = (id: string, extra: Partial<Card>) =>
      t.backend.createCard(
        project,
        Card.parse({
          ...newCard(id),
          project: "app",
          writeScope: [`src/${id}/**`],
          createdAt: "2026-12-01T00:00:00Z",
          ...extra,
        }),
      );
    await make("APP-1", { status: "ready", dependsOn: ["APP-2"] });
    await make("APP-2", { status: "backlog", backlog: "near-term", writeScope: wide, ...dependency });
    return t;
  }

  it("splits the dependency with the replan session, promotes its first piece and starts the dependent after them", async () => {
    const t = await wideSeed(`\`\`\`boros-replan\n${JSON.stringify(pieces)}\n\`\`\``);
    await t.heart.command("app", "eat");
    // The split runs in the background; the next tick promotes the first piece.
    for (let i = 0; i < 6 && t.backend.cards.get("app/APP-2")?.status !== "ready"; i++) {
      await t.heart.idle();
      t.heart.economy.setEat("app", "eating", null);
      await t.heart.tick();
    }
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("ready");
    const all = [...t.backend.cards.values()];
    const second = all.find((c) => c.title === "Two");
    expect(second?.dependsOn).toEqual(["APP-2"]);
    // Promotion adds each file's sibling test (implied scope, boros#1103).
    expect(t.backend.cards.get("app/APP-2")?.writeScope).toEqual([
      ...wide.slice(0, 2),
      "src/wide/f0.test.ts",
      "src/wide/f1.test.ts",
    ]);
    expect(t.backend.cards.get("app/APP-1")?.dependsOn).toEqual([second?.id]);
  });

  it("never replans a spec-backed dependency above the cap and tells the head once to split its phase", async () => {
    const asked: string[] = [];
    const t = await wideSeed(`\`\`\`boros-replan\n${JSON.stringify(pieces)}\n\`\`\``, asked, {
      spec: { dir: "specs/001-wide", phase: "US1" },
    });
    for (let i = 0; i < 4; i++) {
      t.heart.economy.setEat("app", "eating", null);
      await t.heart.tick();
      await t.heart.idle();
    }
    expect(asked).toHaveLength(0);
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("backlog");
    expect([...t.backend.cards.values()].some((c) => c.title === "Two")).toBe(false);
    expect(t.logged.filter((l) => l.includes("APP-2 cannot be promoted by boros"))).toHaveLength(1);
    expect(t.logged.some((l) => l.includes("backed by a spec"))).toBe(true);
  });

  it("never starts or replans a Ready spec-backed card above the cap and tells the head once to split its phase", async () => {
    const asked: string[] = [];
    const t = setup({
      respond: (opts) => {
        if (opts.level === "investigator") {
          asked.push(opts.cwd ?? "");
          return `\`\`\`boros-replan\n${JSON.stringify(pieces)}\n\`\`\``;
        }
        if (opts.level === "planner") return "ok";
        return "working";
      },
      hang: (opts) => opts.level !== "planner" && opts.level !== "investigator",
    });
    t.settings.update({ scheduler: { wavePromoteAt: 0, scopeCap: 2 } });
    // The spec is on the default branch: the card is held by its scope, not by its spec (ADR 0036).
    const dir = "specs/001-wide";
    mkdirSync(join(t.code, dir), { recursive: true });
    writeFileSync(join(t.code, dir, "spec.md"), "# Wide\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "docs: add the spec");
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        status: "ready",
        writeScope: wide,
        createdAt: "2026-12-01T00:00:00Z",
        spec: { dir, phase: "US1" },
      }),
    );
    const notes = () =>
      [...t.heart.headNotes.values()].flat().filter((n) => n.includes("APP-1 cannot start"));
    for (let i = 0; i < 4; i++) {
      t.heart.economy.setEat("app", "eating", null);
      await t.heart.tick();
      await t.heart.idle();
      await t.heart.specGate.idle();
    }
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toContain("it is backed by a spec, which boros does not split");
    expect(asked).toHaveLength(0);
    expect(t.fake.sessions.filter((o) => o.level === "executor")).toHaveLength(0);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect([...t.backend.cards.values()].some((c) => c.title === "Two")).toBe(false);
  });

  it("tells the head once when the split fails, and does not ask again", async () => {
    const asked: string[] = [];
    const t = await wideSeed("no block", asked);
    for (let i = 0; i < 4; i++) {
      t.heart.economy.setEat("app", "eating", null);
      await t.heart.tick();
      await t.heart.idle();
    }
    // Two answers at most: the session's one retry in the single attempt; a later tick never asks again.
    const first = asked.length;
    expect(first).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) {
      t.heart.economy.setEat("app", "eating", null);
      await t.heart.tick();
      await t.heart.idle();
    }
    expect(asked).toHaveLength(first);
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("backlog");
    expect(t.logged.filter((l) => l.includes("APP-2 cannot be promoted by boros"))).toHaveLength(1);
  });
});
