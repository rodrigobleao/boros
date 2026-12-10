import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { MemoryBackend } from "../core/backend";
import { CardIds } from "../db/card-ids";
import { Db } from "../db/database";
import { frozenContracts, isReady } from "../scheduler/select";
import { checkPieces, type ReplanDeps, replanCard } from "./replan";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/repo", github: "o/web" }],
};

function card(p: Partial<Card> & { id: string }): Card {
  return {
    title: p.id,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: [],
    tokenBudget: 300000,
    acceptance: ["works"],
    createdAt: "2026-01-01T00:00:00Z",
    ...p,
  };
}

const files = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `src/mod/f${String(i + from).padStart(2, "0")}.ts`);

/** A fake planning session that answers each turn with the next reply. */
function fakeSessions(replies: string[]) {
  const sent: string[] = [];
  const started: Array<{ title: string; level: string; instructions: string }> = [];
  let ended = 0;
  const sessions: ReplanDeps["sessions"] = {
    start: ((spec: { title: string; level: string; instructions: string }) => {
      started.push(spec);
      return { id: `s${started.length}` };
    }) as unknown as ReplanDeps["sessions"]["start"],
    send: (async (_id: string, message: string) => {
      sent.push(message);
      return { text: replies.shift() ?? "", isError: false, costUsd: 0, tokens: 0 };
    }) as unknown as ReplanDeps["sessions"]["send"],
    end: (() => {
      ended++;
    }) as unknown as ReplanDeps["sessions"]["end"],
  };
  return { sessions, sent, started, ended: () => ended };
}

const block = (pieces: unknown[]) =>
  `Here is the split.\n\n\`\`\`boros-replan\n${JSON.stringify({ pieces })}\n\`\`\``;

function setup(replies: string[]) {
  const backend = new MemoryBackend();
  const db = new Db(":memory:");
  const fake = fakeSessions(replies);
  const audits: Array<{ card: string; action: string; before: Card | null }> = [];
  const cached: string[] = [];
  const deps: ReplanDeps = {
    sessions: fake.sessions,
    protocol: () => "# Replan protocol",
    backend,
    cardIds: new CardIds(db),
    cached: (_p, c) => cached.push(c.id),
    audit: (_p, id, action, _s, before) => audits.push({ card: id, action, before }),
    risk: (c) => c.risk,
    now: () => new Date("2026-12-10T00:00:00Z"),
    warn: () => {},
  };
  return { backend, deps, fake, audits, cached };
}

describe("replanning a card above the cap (HEART-114)", () => {
  it("splits it into chained cards under the cap: the issue keeps the first piece, dependents wait for the last", async () => {
    const big = card({
      id: "APP-7",
      writeScope: files(0, 30),
      produces: ["api"],
      dependsOn: ["APP-1"],
    });
    const t = setup([
      block([
        { title: "Part one", acceptance: ["one"], writeScope: files(0, 10) },
        { title: "Part two", acceptance: ["two"], writeScope: files(10, 20) },
        { title: "Part three", acceptance: ["three"], writeScope: files(20, 30) },
      ]),
    ]);
    await t.backend.createCard(project, card({ id: "APP-1", status: "done" }));
    await t.backend.createCard(project, big);
    await t.backend.createCard(project, card({ id: "APP-9", dependsOn: ["APP-7"], consumes: ["api"] }));

    const r = await replanCard(t.deps, project, big, 12, "above the cap");

    expect(r.ok).toBe(true);
    const cards = await t.backend.listCards(project);
    const byId = new Map(cards.map((c) => [c.id, c]));
    const first = byId.get("APP-7");
    expect(first?.title).toBe("Part one");
    expect(first?.writeScope).toEqual(files(0, 10));
    expect(first?.dependsOn).toEqual(["APP-1"]);
    expect(first?.issue?.number).toBe(2);
    expect(byId.get("APP-10")).toMatchObject({ title: "Part two", dependsOn: ["APP-7"], produces: [] });
    expect(byId.get("APP-11")).toMatchObject({
      title: "Part three",
      dependsOn: ["APP-10"],
      produces: ["api"],
    });
    expect(byId.get("APP-9")?.dependsOn).toEqual(["APP-11"]);
    expect(t.audits.map((a) => `${a.action} ${a.card}`)).toEqual([
      "update_card APP-7",
      "create_cards APP-10",
      "create_cards APP-11",
      "update_card APP-9",
    ]);
    expect(t.fake.started[0]).toMatchObject({ title: "Replan APP-7", level: "investigator" });
    expect(t.fake.sent[0]).toContain("at most 12 entries");
    expect(t.fake.ended()).toBe(1);
  });

  it("makes the pieces start in order", async () => {
    const big = card({ id: "APP-7", writeScope: files(0, 4) });
    const t = setup([
      block([
        { title: "A", acceptance: ["a"], writeScope: files(0, 2) },
        { title: "B", acceptance: ["b"], writeScope: files(2, 4) },
      ]),
    ]);
    await t.backend.createCard(project, big);
    await replanCard(t.deps, project, big, 2, "too wide");

    const ready = async () => {
      const cards = await t.backend.listCards(project);
      const byId = new Map(cards.map((c) => [c.id, c]));
      return cards.filter((c) => isReady(c, byId, frozenContracts(cards))).map((c) => c.id);
    };
    expect(await ready()).toEqual(["APP-7"]);
    const first = t.backend.cards.get("app/APP-7");
    if (first) t.backend.cards.set("app/APP-7", { ...first, status: "done" });
    expect(await ready()).toEqual(["APP-8"]);
  });

  it("asks again once when a piece is above the cap, then gives up without changing anything", async () => {
    const big = card({ id: "APP-7", writeScope: files(0, 6) });
    const wide = block([
      { title: "A", acceptance: ["a"], writeScope: files(0, 5) },
      { title: "B", acceptance: ["b"], writeScope: files(5, 6) },
    ]);
    const t = setup([wide, wide]);
    await t.backend.createCard(project, big);

    const r = await replanCard(t.deps, project, big, 3, "too wide");

    expect(r).toEqual({
      ok: false,
      reason: expect.stringContaining("piece 1 has 5 write scope entries, above 3"),
    });
    expect(t.fake.sent[1]).toContain("The split cannot be saved");
    expect(await t.backend.listCards(project)).toEqual([{ ...big, issue: expect.anything() }]);
  });

  it("refuses a piece that writes outside the card's scope", () => {
    const big = card({ id: "APP-7", writeScope: ["src/a.ts", "lib/**"] });
    expect(
      checkPieces(
        big,
        [
          { title: "A", acceptance: ["a"], writeScope: ["src/a.ts", "lib/x/y.ts"] },
          { title: "B", acceptance: ["b"], writeScope: ["src/other.ts", "src/**"] },
        ],
        5,
      ),
    ).toBe(
      "piece 2 writes src/other.ts, outside APP-7's write scope; piece 2 writes src/**, outside APP-7's write scope",
    );
  });
});
