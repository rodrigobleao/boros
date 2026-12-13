import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, chatSays, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
const replanBlock = (pieces: unknown[]) =>
  `Split.\n\n\`\`\`boros-replan\n${JSON.stringify({ pieces })}\n\`\`\``;

/**
 * A heart whose head answers with `say`'s action, whose replan sessions split as `pieces`, and whose fangs record
 * their instructions and stop.
 */
function impliedSetup(pieces: unknown[] = []) {
  let next = "ok";
  const fangs: string[] = [];
  const t = setup({
    respond: (opts, text) => {
      if (text.startsWith("Split ")) return replanBlock(pieces);
      if (opts.level === "planner") return next;
      if (opts.level === "investigator") return approve;
      fangs.push(opts.instructions ?? "");
      return report("blocked");
    },
  });
  const project = t.heart.projects.get("app");
  const head = t.heart.head("app");
  const say = async (action: unknown) => {
    next = block(action);
    await t.heart.chat(head.id, "do it");
  };
  const byTitle = (title: string) => [...t.backend.cards.values()].find((c) => c.title === title);
  const put = (c: Partial<Card> & { id: string }) =>
    t.backend.createCard(
      project,
      Card.parse({
        ...newCard(c.id),
        project: "app",
        status: "ready",
        createdAt: "2026-12-13T00:00:00Z",
        ...c,
      }),
    );
  /** Commit files into the project's repository, so the implied rules for new files see them as existing. */
  const commit = (files: string[]) => {
    for (const f of files) {
      mkdirSync(join(t.code, f, ".."), { recursive: true });
      writeFileSync(join(t.code, f), "export {};\n");
    }
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "files");
  };
  return { ...t, project, head, say, byTitle, put, commit, fangs };
}

describe("create_cards, promote_card and the replan add implied files to a card's scope (boros#1103)", () => {
  it("create_cards adds the changelog fragment, the migrations registry and the numbered ADR path", async () => {
    const t = impliedSetup();
    await t.say({
      action: "create_cards",
      cards: [
        newCard("APP-?1", {
          title: "Brain, migration and ADR",
          writeScope: ["brain/head.md", "apps/heart/src/db/migrations/*-notes.ts", "docs/adr/0090-notes.md"],
        }),
      ],
    });
    const card = t.byTitle("Brain, migration and ADR");
    expect(card).toBeDefined();
    expect(card?.writeScope).toEqual([
      "brain/head.md",
      "apps/heart/src/db/migrations/*-notes.ts",
      "docs/adr/0090-notes.md",
      `brain/changelog.d/${card?.id}.md`,
      "apps/heart/src/db/migrations.ts",
      "docs/adr/*-notes.md",
    ]);
  });

  it("promote_card adds the changelog fragment, the migrations registry and the numbered ADR path", async () => {
    const t = impliedSetup();
    await t.put({ id: "APP-1", status: "backlog", backlog: "near-term", writeScope: [], acceptance: [] });
    await t.say({
      action: "promote_card",
      card: "APP-1",
      fields: {
        writeScope: ["brain/head.md", "apps/heart/src/db/migrations/*-notes.ts", "docs/adr/0090-notes.md"],
        acceptance: ["works"],
        tokenBudget: 100000,
        risk: "low",
      },
    });
    const card = t.backend.cards.get("app/APP-1");
    expect(card?.status).toBe("ready");
    expect(card?.writeScope).toEqual([
      "brain/head.md",
      "apps/heart/src/db/migrations/*-notes.ts",
      "docs/adr/0090-notes.md",
      "brain/changelog.d/APP-1.md",
      "apps/heart/src/db/migrations.ts",
      "docs/adr/*-notes.md",
    ]);
  });

  it("a replan gives each piece the changelog fragment, the migrations registry and the ADR path it implies", async () => {
    const t = impliedSetup([
      { title: "Brain piece", acceptance: ["one"], writeScope: ["brain/head.md", "docs/adr/0090-notes.md"] },
      {
        title: "Migration piece",
        acceptance: ["two"],
        writeScope: ["brain/x.md", "db/migrations/*-notes.ts"],
      },
    ]);
    const card = await t.put({
      id: "APP-1",
      writeScope: [
        "brain/head.md",
        "brain/x.md",
        "brain/changelog.d/APP-1.md",
        "db/migrations/*-notes.ts",
        "db/migrations.ts",
        "docs/adr/0090-notes.md",
        "docs/adr/*-notes.md",
      ],
    });
    const split = await t.heart.replan(t.project, card, "too wide");
    expect(split.ok).toBe(true);
    const second = split.ok ? (split.pieces[1]?.id ?? "") : "";
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual([
      "brain/head.md",
      "docs/adr/0090-notes.md",
      "brain/changelog.d/APP-1.md",
      "docs/adr/*-notes.md",
    ]);
    expect(t.backend.cards.get(`app/${second}`)?.writeScope).toEqual([
      "brain/x.md",
      "db/migrations/*-notes.ts",
      `brain/changelog.d/${second}.md`,
      "db/migrations.ts",
    ]);
  });

  it("gives created and promoted cards their sibling tests, and the wiring files only for a new heart or runner module", async () => {
    const t = impliedSetup();
    t.commit(["apps/heart/src/heart/old.ts", "apps/heart/src/pipeline/runner/old.ts"]);
    await t.say({
      action: "create_cards",
      cards: [
        newCard("APP-?1", {
          title: "New modules",
          writeScope: ["apps/heart/src/heart/fresh.ts", "src/x.ts"],
        }),
        newCard("APP-?2", {
          title: "Old modules",
          writeScope: ["apps/heart/src/heart/old.ts", "apps/heart/src/pipeline/runner/old.ts"],
        }),
      ],
    });
    expect(t.byTitle("New modules")?.writeScope).toEqual([
      "apps/heart/src/heart/fresh.ts",
      "src/x.ts",
      "apps/heart/src/heart/fresh.test.ts",
      "apps/heart/src/heart.ts",
      "apps/heart/src/heart/support.ts",
      "src/x.test.ts",
    ]);
    expect(t.byTitle("Old modules")?.writeScope).toEqual([
      "apps/heart/src/heart/old.ts",
      "apps/heart/src/pipeline/runner/old.ts",
      "apps/heart/src/heart/old.test.ts",
      "apps/heart/src/pipeline/runner/old.test.ts",
    ]);

    await t.put({ id: "APP-9", status: "backlog", backlog: "near-term", writeScope: [], acceptance: [] });
    await t.say({
      action: "promote_card",
      card: "APP-9",
      fields: {
        writeScope: ["apps/heart/src/pipeline/runner/fresh.ts"],
        acceptance: ["works"],
        tokenBudget: 100000,
        risk: "low",
      },
    });
    expect(t.backend.cards.get("app/APP-9")?.writeScope).toEqual([
      "apps/heart/src/pipeline/runner/fresh.ts",
      "apps/heart/src/pipeline/runner/fresh.test.ts",
      "apps/heart/src/pipeline/runner.ts",
    ]);
  });

  it("create_cards and promote_card never refuse a card for implied files above scheduler.scopeCap", async () => {
    const t = impliedSetup();
    t.settings.update({ scheduler: { scopeCap: 3 } });
    await t.say({
      action: "create_cards",
      cards: [newCard("APP-?1", { title: "Three files", writeScope: ["src/a.ts", "src/b.ts", "src/c.ts"] })],
    });
    expect(t.byTitle("Three files")?.writeScope).toHaveLength(6);
    await t.put({ id: "APP-9", status: "backlog", backlog: "near-term", writeScope: [], acceptance: [] });
    await t.say({
      action: "promote_card",
      card: "APP-9",
      fields: {
        writeScope: ["lib/a.ts", "lib/b.ts", "lib/c.ts"],
        acceptance: ["works"],
        tokenBudget: 100000,
        risk: "low",
      },
    });
    expect(t.backend.cards.get("app/APP-9")?.status).toBe("ready");
    expect(t.backend.cards.get("app/APP-9")?.writeScope).toHaveLength(6);
    expect(chatSays(t.heart, t.head.id, "above scheduler.scopeCap")).toBe(false);
  });

  it("a split piece gets its sibling tests and is neither refused nor split again for them above the cap", async () => {
    const t = impliedSetup([
      { title: "First half", acceptance: ["one"], writeScope: ["src/a.ts", "src/b.ts", "src/c.ts"] },
      { title: "Second half", acceptance: ["two"], writeScope: ["src/d.ts", "src/e.ts", "src/f.ts"] },
    ]);
    t.settings.update({ scheduler: { scopeCap: 3 } });
    await t.put({ id: "APP-1", writeScope: ["src/**"] });
    t.commit(["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts", "src/f.ts"]);

    await t.heart.command("app", "eat");
    await until(() => t.fangs.length > 0, 10_000);

    const first = ["src/a.ts", "src/b.ts", "src/c.ts", "src/a.test.ts", "src/b.test.ts", "src/c.test.ts"];
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({ title: "First half", writeScope: first });
    const second = t.byTitle("Second half");
    expect(second?.writeScope).toEqual([
      "src/d.ts",
      "src/e.ts",
      "src/f.ts",
      "src/d.test.ts",
      "src/e.test.ts",
      "src/f.test.ts",
    ]);
    // The first piece starts with its implied tests: no second split of it.
    const scopeLine = t.fangs[0]?.split("\n").find((l) => l.startsWith("- Write scope:"));
    expect(scopeLine).toBe(`- Write scope: ${first.join(", ")}`);
    expect([...t.backend.cards.values()].filter((c) => c.title === "First half")).toHaveLength(1);
  });
});
