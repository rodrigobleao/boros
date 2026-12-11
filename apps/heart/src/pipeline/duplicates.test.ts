import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, setup, stopHeart } from "../../test/heart-setup";
import type { JudgeAnswer } from "../sessions/protocol";
import { closeness, ProblemMatcher, sameProblem, trackedCard } from "./duplicates";

const card = (title: string, writeScope: string[]) => ({ title, writeScope });

describe("whether a finding repeats an open card", () => {
  it("matches the same problem reported against another file (FIX-12 and FIX-10)", () => {
    expect(
      sameProblem(
        { title: "Heart tests time out on a loaded machine", path: "apps/heart/package.json" },
        card("Real-git heart tests time out under load", ["apps/heart/src/heart.test.ts"]),
      ),
    ).toBe(true);
  });

  it("matches the same title in the same file", () => {
    expect(
      sameProblem({ title: "Unused import", path: "lib/a.ts" }, card("Unused import", ["lib/a.ts"])),
    ).toBe(true);
  });

  it("keeps a short, common title in another file apart: it is another problem", () => {
    expect(
      sameProblem({ title: "Unused import", path: "lib/b.ts" }, card("Unused import", ["lib/a.ts"])),
    ).toBe(false);
  });

  it("keeps different problems apart, even about the same feature", () => {
    expect(
      sameProblem(
        { title: "Architecture doc omits the create_cards tap", path: "docs/architecture.md" },
        card("plan-cards skill does not mention the create_cards tap", ["brain/skills/plan-cards/SKILL.md"]),
      ),
    ).toBe(false);
    expect(
      sameProblem(
        {
          title: "A reply to a waiting fang is not stored as a user message",
          path: "apps/heart/src/pipeline/runner.ts",
        },
        card("POST /api/chat reports success when delivery fails", ["apps/heart/src/server/app.ts"]),
      ),
    ).toBe(false);
  });

  it("keeps two problems in the same file apart", () => {
    expect(
      sameProblem({ title: "Missing test for retry", path: "lib/a.ts" }, card("Unused import", ["lib/a.ts"])),
    ).toBe(false);
  });
});

describe("how close a problem is to a tracked one", () => {
  const tracked = { title: "Icon PNG render test times out under load", paths: ["ui/icons.test.ts"] };
  const problem = (title: string, path: string) => ({ title, paths: [path], evidence: "" });

  it("is the same for the same title in the same file", () => {
    expect(closeness(problem(tracked.title, "ui/icons.test.ts"), tracked)).toBe("same");
  });

  it("is a close call for other words about the same file", () => {
    expect(
      closeness(problem("PNG render of icons.test.ts exceeds its timeout", "ui/icons.test.ts"), tracked),
    ).toBe("close");
  });

  it("keeps planned cards worded alike over one folder apart", () => {
    const planned = { title: "Add logout API", paths: ["src/**"], evidence: "", planned: true };
    expect(closeness(planned, { title: "Add login API", paths: ["src/**"] })).toBe("different");
  });

  it("is related for another problem in the same file", () => {
    expect(closeness(problem("Unused import", "ui/icons.test.ts"), tracked)).toBe("related");
  });

  it("is different for another problem in another file", () => {
    expect(closeness(problem("Unused import", "lib/a.ts"), tracked)).toBe("different");
  });
});

describe("matching a problem with the judge's help", () => {
  const card = (id: string, title: string) =>
    trackedCard({ id, title, writeScope: ["a.ts"], acceptance: [] } as unknown as Card);
  const tracked = [card("FIX-1", "Parser crashes on empty input")];
  const candidate = { title: "Reader fails on empty input", paths: ["a.ts"], evidence: "TypeError" };
  const project = { slug: "app" } as Project;
  const judging = (choice: string) => {
    let asked = 0;
    const judge = {
      judge: async (): Promise<JudgeAnswer[]> => {
        asked += 1;
        return [
          {
            id: "duplicate-1",
            verdict: "decide",
            choice,
            rationale: "read both",
            confidence: "high",
            reversalCost: "low",
            door: "two-way",
          },
        ];
      },
    };
    return { matcher: new ProblemMatcher(judge), asked: () => asked };
  };

  it("joins a close call the judge says is the same", async () => {
    const match = await judging("same").matcher.match(project, candidate, tracked);
    expect(match.same?.ref).toBe("FIX-1");
  });

  it("links a close call the judge says is related", async () => {
    const match = await judging("related").matcher.match(project, candidate, tracked);
    expect(match).toMatchObject({ related: { ref: "FIX-1" } });
    expect(match.same).toBeUndefined();
  });

  it("leaves a close call the judge says is different alone", async () => {
    expect(await judging("different").matcher.match(project, candidate, tracked)).toEqual({});
  });

  it("links, and never joins, when the judge fails", async () => {
    const matcher = new ProblemMatcher({ judge: () => Promise.reject(new Error("no judge")) });
    const match = await matcher.match(project, candidate, tracked);
    expect(match).toMatchObject({ related: { ref: "FIX-1" } });
  });

  it("asks once about the same two problems", async () => {
    const t = judging("related");
    await t.matcher.match(project, candidate, tracked);
    await t.matcher.match(project, candidate, tracked);
    expect(t.asked()).toBe(1);
  });
});

describe("filing a problem that is already tracked", () => {
  afterEach(stopHeart);

  const block = (...actions: unknown[]) =>
    actions.map((a) => `\`\`\`boros-action\n${JSON.stringify(a)}\n\`\`\``).join("\n");

  /** A heart whose head runs what `say` sends and whose judge rules `ruling` on every duplicate question. */
  function filingSetup(ruling = "same") {
    let next = "";
    const judged: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.instructions.includes("You are the boros judge")) {
          judged.push(text);
          const ids = [...text.matchAll(/### Question (duplicate-\d+)/g)].map((m) => m[1]);
          const answers = ids.map((id) => ({
            id,
            verdict: "decide",
            choice: ruling,
            rationale: "read both",
            confidence: "high",
            reversalCost: "low",
            door: "two-way",
          }));
          return `\`\`\`boros-judgement\n${JSON.stringify({ answers })}\n\`\`\``;
        }
        const reply = next;
        next = "";
        return reply;
      },
      writes: {},
    });
    const head = t.heart.head("app");
    const say = async (...actions: unknown[]) => {
      next = block(...actions);
      await t.heart.chat(head.id, "do it");
    };
    const project = () => t.heart.projects.get("app");
    const card = (id: string) => t.backend.cards.get(`app/${id}`) as Card;
    const comments = (id: string) => t.backend.comments.filter((c) => c.card === id).map((c) => c.body);
    const notes = () =>
      t.heart.sessions
        .messages(head.id)
        .filter((m) => m.role === "system")
        .map((m) => m.text)
        .join("\n");
    const found = (from: string, finding: Record<string, unknown>) =>
      t.heart.createFollowUps(
        project(),
        card(from),
        [finding as { title: string; path: string; detail: string }],
        head.id,
      );
    const fixes = () => [...t.backend.cards.values()].filter((c) => c.id.startsWith("FIX-"));
    const finders = () =>
      say({
        action: "create_cards",
        cards: [
          newCard("FIX-31", { title: "Evolve skill finds adopted items", writeScope: ["skills/a/**"] }),
          newCard("FIX-32", { title: "Interview skill expects metadata", writeScope: ["skills/b/**"] }),
        ],
      });
    return { ...t, say, found, finders, card, comments, notes, fixes, project, judged };
  }

  const ICONS = "apps/ui/src/icons.test.ts";
  const first = {
    title: "Icon PNG render test times out under load",
    path: ICONS,
    detail: "vitest: 5 s timeout in 'are what the render script produces'",
  };
  const second = {
    title: "icons.test.ts PNG render exceeds its timeout when suites run in parallel",
    path: ICONS,
    detail: "the render test passes alone and times out in pnpm check",
  };

  it("joins the second report of FIX-38, filed by FIX-31 and FIX-32 at once", async () => {
    const t = filingSetup();
    await t.finders();
    const tracking = await Promise.all([t.found("FIX-31", first), t.found("FIX-32", second)]);
    const filed = t.fixes().filter((c) => c.writeScope.includes(ICONS));
    expect(filed).toHaveLength(1);
    const id = filed[0]?.id ?? "";
    expect(tracking).toEqual([[id], [id]]);
    expect(t.comments(id).join("\n")).toMatch(/Also found by FIX-3[12]: .*PNG render/);
    expect(t.notes()).toContain(`joined ${id}`);
  });

  it("joins the exact same report without asking the judge", async () => {
    const t = filingSetup();
    await t.finders();
    await t.found("FIX-31", first);
    t.judged.length = 0;
    await t.found("FIX-32", first);
    expect(t.fixes().filter((c) => c.writeScope.includes(ICONS))).toHaveLength(1);
    expect(t.judged.filter((q) => q.includes("duplicate-1"))).toEqual([]);
  });

  it("creates a related but different problem with a link", async () => {
    const t = filingSetup();
    await t.finders();
    const [one = ""] = await t.found("FIX-31", first);
    const [two = ""] = await t.found("FIX-32", { title: "Unused import", path: ICONS, detail: "biome" });
    expect(two).not.toBe(one);
    expect(t.comments(two).join("\n")).toContain(`related: ${one}`);
  });

  it("appends to the sweep item that already records a small finding", async () => {
    const t = filingSetup();
    await t.finders();
    const small = { title: "Unused import in shell", path: "lib/shell.ts", detail: "biome", kind: "cleanup" };
    await t.found("FIX-31", small);
    await t.found("FIX-32", { ...small, detail: "line 3: Tier is never used" });
    const items = t.heart.sweep.unfinished("app");
    expect(items).toHaveLength(1);
    expect(items[0]?.detail).toContain("Also found by FIX-32: ");
    expect(items[0]?.detail).toContain("Tier is never used");
    expect(t.fixes().filter((c) => c.writeScope.includes("lib/shell.ts"))).toEqual([]);
  });

  it("turns a swept finding reported as a bug into one card, ending the item", async () => {
    const t = filingSetup();
    await t.finders();
    const small = { title: "Retry loop never ends", path: "lib/retry.ts", detail: "odd", kind: "cleanup" };
    await t.found("FIX-31", small);
    const [id = ""] = await t.found("FIX-32", { ...small, kind: "bug" });
    expect(t.heart.sweep.unfinished("app")).toEqual([]);
    expect(t.comments(id).join("\n")).toContain("related: sweep #1");
  });

  it("answers create_cards with the joined card and creates the rest", async () => {
    const t = filingSetup();
    const title = "Export the board as CSV";
    await t.say({ action: "create_cards", cards: [newCard("APP-1", { title })] });
    await t.say({
      action: "create_cards",
      cards: [
        newCard("APP-?1", { title }),
        newCard("APP-?2", { title: "Dark mode for settings", writeScope: ["ui/**"], dependsOn: ["APP-?1"] }),
      ],
    });
    expect(t.notes()).toContain("joined APP-1 (you sent APP-?1, ready)");
    expect([...t.backend.cards.keys()]).toEqual(["app/APP-1", "app/APP-2"]);
    expect(t.card("APP-2").dependsOn).toEqual(["APP-1"]);
    expect(t.comments("APP-1").join("\n")).toContain("Also found by the head: ");
  });

  it("creates the replacement of a card the same message cancels", async () => {
    const t = filingSetup();
    const title = "Export the board as CSV";
    await t.say({ action: "create_cards", cards: [newCard("APP-1", { title })] });
    await t.say(
      { action: "create_cards", cards: [newCard("APP-?1", { title })] },
      { action: "cancel_card", card: "APP-1", reason: "replaced" },
    );
    expect(t.card("APP-2")?.status).toBe("ready");
    expect(t.card("APP-1").status).toBe("cancelled");
  });

  it("joins a problem of the heart to the open card of it", async () => {
    const t = filingSetup();
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
    });
    const failure = (message: string) => {
      const e = new Error(message);
      e.stack = `Error\n    at write (${join(t.paths.repo, "apps/heart/src/status/board.ts")}:1:1)`;
      return e;
    };
    await t.heart.reportProblem(failure("rm returned EISDIR on the status folder"), "status files");
    await t.heart.reportProblem(failure("status folder removal fails: EISDIR from rm"), "status board");
    const filed = [...t.backend.cards.values()].filter((c) => c.project === "boros");
    expect(filed).toHaveLength(1);
    expect(t.comments(filed[0]?.id ?? "").join("\n")).toContain("Also found by the heart: status board");
  });
});
