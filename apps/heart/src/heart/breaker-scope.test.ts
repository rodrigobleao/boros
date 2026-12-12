/** An open circuit breaker diagnosed through the heart: its action, and its hold scoped to the failing area (FIX-249). */
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

const TEST = "src/shared/x.test.ts > x > works";

/** A heart with APP-1 (it can touch src/shared) and APP-2 (docs only), and a remote main whose CI says `main`. */
async function twoCards(main: "success" | "failure") {
  const t = setup({
    respond: (o) =>
      o.level === "planner"
        ? `\`\`\`boros-action\n${JSON.stringify({
            action: "create_cards",
            cards: [
              newCard("APP-1", { writeScope: ["src/shared/**"] }),
              newCard("APP-2", { title: "Docs card", writeScope: ["docs/**"] }),
            ],
          })}\n\`\`\``
        : o.level === "investigator"
          ? approve
          : report("done", { lessons: [] }),
    writes: (o): Record<string, string> =>
      basename(o.cwd).endsWith("APP-2") ? { "docs/APP-2.md": "docs\n" } : { "src/shared/a.ts": "a\n" },
  });
  const remote = join(t.root, "origin.git");
  git(t.root, "init", "-q", "--bare", "-b", "main", remote);
  git(t.code, "remote", "add", "origin", remote);
  git(t.code, "push", "-q", "origin", "main");
  t.backend.refCheck = () => main;
  await createCards(t.heart, []);
  await t.heart.cards(t.heart.projects.get("app"));
  // Two cards outside the board fail the same test: the breaker opens (FIX-248).
  for (const id of ["X-1", "X-2"])
    t.heart.safety.verdict(
      "app",
      { id, repo: "web", writeScope: [`src/${id}/**`] },
      { kind: "code", failing: [TEST], signature: TEST, startedAt: null, named: "tests" },
    );
  expect(t.heart.safety.breakers.view("app").state).toBe("open");
  const card = (id: string) => {
    const c = t.backend.cards.get(`app/${id}`);
    if (!c) throw new Error(`no ${id}`);
    return c;
  };
  return { ...t, card };
}

describe("an open circuit breaker through the heart (FIX-249)", () => {
  it("starts a Ready card whose write scope cannot touch the failing area and holds one that can, with the reason in cardHold", async () => {
    const t = await twoCards("success");
    // Until it is diagnosed, the breaker holds every new card.
    expect(t.heart.cardHold("app", t.card("APP-2"))).toMatch(/^circuit breaker: /);
    await t.heart.tick();
    await until(() => t.heart.safety.breakers.diagnosis("app") !== null);
    expect(t.heart.safety.breakers.diagnosis("app")?.kind).toBe("same_test");
    // Main is green: the FIX card naming the test is filed, and the notification says so.
    const fix = [...t.backend.cards.values()].find((c) => c.title.includes(TEST));
    expect(fix?.writeScope).toEqual(["src/shared/x.test.ts"]);
    const told = t.heart.notifier.list().find((n) => n.title === "app: circuit breaker diagnosed");
    expect(told?.body).toContain(`Action: ${fix?.id} fixes the test`);

    expect(t.heart.cardHold("app", t.card("APP-2"))).toBeNull();
    expect(t.heart.cardHold("app", t.card("APP-1"))).toMatch(
      /^circuit breaker: its circuit breaker is open .*APP-1's write scope can touch the failing area/,
    );
    await t.heart.command("app", "eat");
    await until(() => t.card("APP-2").status === "done");
    expect(t.card("APP-2").status).toBe("done");
    expect(t.card("APP-1").status).toBe("ready");
    expect(t.heart.safety.breakers.view("app").state).toBe("open");
  });

  it("opens main's health incident with its fix as the half-open try when main fails too", async () => {
    const t = await twoCards("failure");
    await t.heart.tick();
    await until(() => t.heart.safety.breakers.diagnosis("app") !== null);
    expect(t.heart.safety.breakers.diagnosis("app")?.kind).toBe("main_red");
    await until(() => t.heart.mainHealth.incident("app", "web")?.fixCard != null);
    const fix = t.heart.mainHealth.incident("app", "web")?.fixCard ?? "";
    expect(t.backend.cards.get(`app/${fix}`)?.type).toBe("fix");
    expect(t.heart.safety.breakers.view("app")).toMatchObject({ state: "half_open", trial: fix });
    expect(t.heart.notifier.list().some((n) => n.event === "main.red")).toBe(true);
  });
});
