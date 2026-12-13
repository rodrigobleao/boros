import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, chatSays, createCards, newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { withPieceIds } from "../pipeline/replan";
import { withFinalRefs } from "./actions";
import { newDependencyCycles } from "./card-changes";

afterEach(stopHeart);

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

/** A heart whose head answers every message with `answer()`; the fangs and reviewers finish their cards. */
function headSetup(answer: () => string) {
  const t = setup({
    respond: (opts) => {
      if (opts.level === "planner") return answer();
      if (opts.level === "investigator") return approve;
      return report("done", { lessons: [] });
    },
  });
  const byTitle = (title: string) => [...t.backend.cards.values()].find((c) => c.title === title);
  return { ...t, byTitle };
}

describe("card creation replaces id placeholders everywhere, write scope included (FIX-258)", () => {
  it("create_cards gives a card its own id in its write scope, and another new card's id in a dependent's", async () => {
    const t = headSetup(() =>
      block({
        action: "create_cards",
        cards: [
          newCard("APP-?1", {
            title: "Notes writer",
            writeScope: ["src/notes.ts", "notes/APP-?1.md"],
            acceptance: ["APP-?1 writes notes/APP-?1.md"],
          }),
          newCard("APP-?2", {
            title: "Notes reader",
            writeScope: ["src/reader.ts", "notes/APP-?1.md", "notes/APP-?2.md"],
            dependsOn: ["APP-?1"],
          }),
        ],
      }),
    );
    await createCards(t.heart, []);
    const writer = t.byTitle("Notes writer");
    const reader = t.byTitle("Notes reader");
    expect(writer).toBeDefined();
    expect(reader).toBeDefined();
    const w = writer?.id ?? "";
    const r = reader?.id ?? "";
    // The sibling test is implied (boros#1103).
    expect(writer?.writeScope).toEqual(["src/notes.ts", `notes/${w}.md`, "src/notes.test.ts"]);
    expect(writer?.acceptance).toEqual([`${w} writes notes/${w}.md`]);
    expect(reader?.writeScope).toEqual([
      "src/reader.ts",
      `notes/${w}.md`,
      `notes/${r}.md`,
      "src/reader.test.ts",
    ]);
    expect(reader?.dependsOn).toEqual([w]);
  });

  it("names a card created as its issue by the issue's file-safe form in a write scope", () => {
    const card = Card.parse({
      ...newCard("FIX-7", { writeScope: ["brain/changelog.d/FIX-7.md", "src/FIX-70.ts"] }),
      project: "boros",
      status: "ready",
      createdAt: "2026-12-13T00:00:00Z",
      dependsOn: ["FIX-7"],
    });
    const fixed = withFinalRefs(card, new Map([["FIX-7", "boros#12"]]));
    expect(fixed.writeScope).toEqual(["brain/changelog.d/boros-12.md", "src/FIX-70.ts"]);
    expect(fixed.dependsOn).toEqual(["boros#12"]);
  });

  it("the replan replaces piece placeholders in each piece, write scope included", async () => {
    const t = setup({
      respond: (opts, text) => {
        if (text.startsWith("Split APP-1"))
          return `Split.\n\n\`\`\`boros-replan\n${JSON.stringify({
            pieces: [
              { title: "Piece A", acceptance: ["APP-?1 works"], writeScope: ["src/a.ts", "src/APP-?.md"] },
              {
                title: "Piece B after APP-?1",
                acceptance: ["APP-? works"],
                writeScope: ["src/b.ts", "src/APP-?2.md"],
              },
            ],
          })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
    });
    const project = t.heart.projects.get("app");
    const card = await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-13T00:00:00Z", status: "ready" }),
    );
    const split = await t.heart.replan(project, card, "too wide");
    expect(split.ok).toBe(true);
    const second = split.ok ? (split.pieces[1]?.id ?? "") : "";
    expect(second).not.toBe("");
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({
      acceptance: ["APP-1 works"],
      writeScope: ["src/a.ts", "src/APP-1.md", "src/a.test.ts"],
    });
    expect(t.backend.cards.get(`app/${second}`)).toMatchObject({
      title: "Piece B after APP-1",
      acceptance: [`${second} works`],
      writeScope: ["src/b.ts", `src/${second}.md`, "src/b.test.ts"],
    });
  });

  it("a placeholder in a piece names the piece's id as a file may name it", () => {
    const piece = { title: "t", acceptance: ["a"], writeScope: ["brain/changelog.d/FIX-?1.md", "src/x.ts"] };
    expect(withPieceIds(piece, ["boros#229", "FIX-300"], 1).writeScope).toEqual([
      "brain/changelog.d/boros-229.md",
      "src/x.ts",
    ]);
  });
});

describe("follow-ups and dependency cycles at creation (FIX-258)", () => {
  /** APP-1's fang stops on its first turn with `first()`; every other fang finishes its card. */
  function finderSetup(first: () => string) {
    let turns = 0;
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return block({
            action: "create_cards",
            cards: [newCard("APP-1", { writeScope: ["src/a/**"] })],
          });
        if (opts.level === "investigator") return approve;
        if (text.includes("boros-duplicates")) return "Not sure.";
        if (!opts.cwd.endsWith("APP-1")) return report("done", { lessons: [] });
        turns += 1;
        return turns === 1 ? first() : report("done", { lessons: [] });
      },
      writes: (opts): Record<string, string> =>
        opts.cwd.endsWith("APP-1") ? { "src/a/a.ts": "a\n" } : { "lib/x.ts": "x\n" },
    });
    const get = (id: string) => t.backend.cards.get(`app/${id}`);
    return { ...t, get };
  }

  it("a follow-up filed from a finding its parent waits for is a dependency of the parent, never the reverse", async () => {
    const t = finderSetup(() =>
      report("blocked", {
        summary: "the helper is broken",
        blocks: "card",
        findings: [{ title: "Helper is broken", path: "lib/x.ts", detail: "x fails", kind: "bug" }],
      }),
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    const followUp = [...t.backend.cards.values()].find((c) => c.title === "Helper is broken");
    expect(followUp?.dependsOn).toEqual([]);
    expect(t.get("APP-1")?.dependsOn).toEqual([followUp?.id]);
  });

  it("refuses at creation new cards that would depend on one another in a cycle", async () => {
    const t = headSetup(() =>
      block({
        action: "create_cards",
        cards: [
          newCard("APP-?1", { title: "First", writeScope: ["src/one.ts"], dependsOn: ["APP-?2"] }),
          newCard("APP-?2", { title: "Second", writeScope: ["src/two.ts"], dependsOn: ["APP-?1"] }),
        ],
      }),
    );
    const { head } = await createCards(t.heart, []);
    expect(t.byTitle("First")).toBeUndefined();
    expect(t.byTitle("Second")).toBeUndefined();
    expect(chatSays(t.heart, head.id, "dependency cycle:")).toBe(true);
  });

  it("finds a cycle through existing unfinished cards, and none through finished ones", () => {
    const existing = [
      { id: "APP-1", status: "ready" as const, dependsOn: ["APP-9"] },
      { id: "APP-2", status: "done" as const, dependsOn: ["APP-9"] },
    ];
    expect(newDependencyCycles(existing, [{ id: "APP-9", dependsOn: ["APP-1"] }])).toEqual([
      ["APP-9", "APP-1", "APP-9"],
    ]);
    expect(newDependencyCycles(existing, [{ id: "APP-9", dependsOn: ["APP-2"] }])).toEqual([]);
  });
});
