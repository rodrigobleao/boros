import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { dependencyResolver } from "./dependencies";
import { describePreflight, preflight } from "./preflight";
import { dependencyPromotions } from "./promotion";
import { blockers, isReady, unblockCount } from "./select";

const card = (id: string, extra: Partial<Card> = {}): Card =>
  Card.parse({
    id,
    title: `Card ${id}`,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v0.1",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: [`src/${id.replace("#", "-")}/**`],
    tokenBudget: 1000,
    acceptance: ["works"],
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  });

/** web#12 (old id WEB-3, done), api#12 (in progress: a bare #12 is ambiguous) and web#7. */
const base = (): Card[] => [
  card("web#12", { alias: "WEB-3", status: "done" }),
  card("api#12", { repo: "api", status: "in_progress" }),
  card("web#7", { status: "in_progress" }),
];
const byId = (cards: Card[]) => new Map(cards.map((c) => [c.id, c]));

describe("dependency references in the scheduler's checks (HEART-141)", () => {
  it("resolves #<number>, repo#<number> and an old id to the same card", () => {
    const resolve = dependencyResolver(base());
    for (const ref of ["#7", "web#7"])
      expect(resolve(ref)).toMatchObject({ ok: true, card: { id: "web#7" } });
    for (const ref of ["WEB-3", "web#12"])
      expect(resolve(ref)).toMatchObject({ ok: true, card: { id: "web#12" } });
  });

  it("finds a card still read under its old id by its issue", () => {
    const old = card("WEB-5", { issue: { number: 5, url: "https://github.com/o/web/issues/5" } });
    const resolve = dependencyResolver([old]);
    expect(resolve("#5")).toMatchObject({ ok: true, card: { id: "WEB-5" } });
    expect(resolve("web#5")).toMatchObject({ ok: true, card: { id: "WEB-5" } });
  });

  it("starts a card whose dependency, named by old id, is done", () => {
    const cards = [...base(), card("web#8", { dependsOn: ["WEB-3"] })];
    const c = cards.at(-1) as Card;
    expect(isReady(c, byId(cards), new Set())).toBe(true);
  });

  it("holds a card whose dependency, named by #<number>, is not done", () => {
    const cards = [...base(), card("web#8", { dependsOn: ["#7", "web#7"] })];
    expect(blockers(cards.at(-1) as Card, byId(cards), new Set())).toEqual(["web#7 (in_progress)"]);
  });

  it("holds a card whose dependency is ambiguous, with the reason", () => {
    const cards = [...base(), card("web#8", { dependsOn: ["#12"] })];
    expect(blockers(cards.at(-1) as Card, byId(cards), new Set())).toEqual([
      "#12 (#12 is ambiguous: web#12 and api#12; name the repository (repo#12))",
    ]);
  });

  it("holds a card whose dependency names no card", () => {
    const cards = [...base(), card("web#8", { dependsOn: ["web#99"] })];
    expect(blockers(cards.at(-1) as Card, byId(cards), new Set())).toEqual(["web#99 (no such card)"]);
  });

  it("preflight rejects an unknown and an ambiguous dependency with a reason", () => {
    const cards = [...base(), card("web#8", { dependsOn: ["web#99", "#12", "#7", "WEB-3"] })];
    const result = preflight(cards);
    expect(result.problems).toEqual([
      { kind: "missing_dependency", card: "web#8", dependsOn: "web#99", status: "unknown" },
      {
        kind: "missing_dependency",
        card: "web#8",
        dependsOn: "#12",
        status: "ambiguous",
        reason: "#12 is ambiguous: web#12 and api#12; name the repository (repo#12)",
      },
    ]);
    expect(describePreflight(result).problems).toEqual([
      "web#8 depends on web#99, which is not a card of this project",
      "web#8 depends on #12, which names no single card: #12 is ambiguous: web#12 and api#12; name the repository (repo#12)",
    ]);
  });

  it("preflight finds a cycle through references", () => {
    const cards = [
      card("web#1", { dependsOn: ["#2"] }),
      card("web#2", { alias: "WEB-2", dependsOn: ["web#1"] }),
    ];
    expect(preflight(cards).problems).toEqual([{ kind: "cycle", cards: ["web#1", "web#2"] }]);
  });

  it("counts the cards a card unblocks through references", () => {
    const cards = [...base(), card("web#8", { dependsOn: ["#7"] }), card("web#9", { dependsOn: ["web#8"] })];
    expect(unblockCount(cards[2] as Card, cards)).toBe(2);
  });

  it("promotes a backlog dependency named by #<number>", () => {
    const cards = [
      card("web#20", { status: "backlog", backlog: "near-term" }),
      card("web#21", { dependsOn: ["#20"] }),
    ];
    expect(dependencyPromotions(cards).promotions.map((p) => p.card.id)).toEqual(["web#20"]);
  });
});
