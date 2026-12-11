import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

describe("a fang's stop that names cards to wait for", () => {
  /** The card a fake executor works on, from its worktree. */
  const cardOf = (cwd: string) => cwd.split("/").at(-1) ?? "";
  const FILES: Record<string, Record<string, string>> = {
    "APP-1": { "src/a/a.ts": "a\n" },
    "APP-2": { "src/b/b.ts": "b\n" },
    "FIX-1": { "lib/x.ts": "x\n" },
  };
  const app1 = newCard("APP-1", { writeScope: ["src/a/**"] });
  const app2 = newCard("APP-2", { writeScope: ["src/b/**"] });

  /** `first` is what APP-1's fang says until `done`; every other fang finishes its card. */
  function stopSetup(first: () => string, cards: unknown[] = [app1, app2]) {
    const heard: string[] = [];
    const state = { done: false };
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        if (text.includes("boros-duplicates")) return "Not sure.";
        if (cardOf(opts.cwd) !== "APP-1") return report("done");
        heard.push(text);
        return state.done ? report("done") : first();
      },
      writes: (opts) => FILES[cardOf(opts.cwd)] ?? {},
    });
    const get = (card: string) => t.backend.cards.get(`app/${card}`);
    const comments = (card: string) => t.backend.comments.filter((c) => c.card === card).map((c) => c.body);
    return { ...t, heard, state, get, comments };
  }

  it("makes the named cards dependencies and moves the card to Ready; it starts after they are done", async () => {
    const t = stopSetup(() => report("blocked", { summary: "APP-2 comes first", waitFor: ["APP-2"] }));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.get("APP-1")).toMatchObject({ status: "ready", dependsOn: ["APP-2"] });
    expect(t.comments("APP-1").some((b) => b.includes("It waits for APP-2"))).toBe(true);
    expect(t.heart.recovery.get("app", "APP-1")).toBeNull();

    t.state.done = true;
    await t.heart.command("app", "eat");
    await until(() => t.get("APP-1")?.status === "done");
    expect(t.get("APP-1")?.status).toBe("done");
    // APP-2 merged before APP-1's second run opened its pull request.
    expect(t.backend.prs.map((p) => p.card)).toEqual(["APP-2", "APP-1"]);
    expect(t.heard.at(-1)).toContain("APP-2 ended.");
  });

  it("files prerequisite findings that do not depend on the card, which depends on them", async () => {
    const t = stopSetup(
      () =>
        report("blocked", {
          summary: "the helper is broken",
          blocks: "card",
          findings: [{ title: "Helper is broken", path: "lib/x.ts", detail: "x fails" }],
        }),
      [app1],
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.get("FIX-1")?.dependsOn).toEqual([]);
    expect(t.get("APP-1")).toMatchObject({ status: "ready", dependsOn: ["FIX-1"] });

    t.state.done = true;
    await t.heart.command("app", "eat");
    await until(() => t.get("APP-1")?.status === "done");
    expect(t.get("APP-1")?.status).toBe("done");
  });

  it("turns around a finding the card filed earlier once the card says it waits for it", async () => {
    let turns = 0;
    const t = stopSetup(() => {
      turns += 1;
      return turns === 1
        ? report("report_bug", {
            findings: [{ title: "Helper is broken", path: "lib/x.ts", detail: "x fails" }],
          })
        : report("blocked", { summary: "FIX-1 comes first", waitFor: ["FIX-1"] });
    }, [app1]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.get("FIX-1")?.dependsOn).toEqual([]);
    expect(t.get("APP-1")).toMatchObject({ status: "ready", dependsOn: ["FIX-1"] });
  });

  it("never adds a dependency that would close a cycle, and reports it once", async () => {
    const t = stopSetup(
      () => report("blocked", { summary: "APP-2 comes first", waitFor: ["APP-2"] }),
      [app1],
    );
    await createCards(t.heart, []);
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({
        ...newCard("APP-2", { dependsOn: ["APP-1"], writeScope: ["src/b/**"] }),
        project: "app",
        status: "ready",
        createdAt: "2026-12-05T00:00:00Z",
      }),
    );
    const refused = () => t.comments("APP-1").filter((b) => b.includes("would close a cycle"));
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.get("APP-1")).toMatchObject({ status: "blocked", dependsOn: [] });
    expect(refused()).toHaveLength(1);
    expect(refused()[0]).toContain("APP-1 → APP-2 → APP-1");

    await t.heart.retryCard("app", "APP-1", "try again");
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.heard).toHaveLength(2);
    expect(t.get("APP-1")?.dependsOn).toEqual([]);
    expect(refused()).toHaveLength(1);
  });

  it("blocks the card as before when it names no card the project has", async () => {
    const t = stopSetup(() => report("blocked", { waitFor: ["APP-9", 7] }), [app1]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.get("APP-1")).toMatchObject({ status: "blocked", dependsOn: [] });
  });
});
