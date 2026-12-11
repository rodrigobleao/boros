import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Card, CardStatus, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import type { JudgeAsk } from "../judge/judge";
import type { JudgeAnswer } from "../sessions/protocol";
import type { PathFate } from "./scope-refresh";
import { type ScopeRefreshDeps, ScopeRefresher } from "./scope-refresh-service";
import { fakeHistory, lines, tempRepo, text } from "./scope-refresh-testing";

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

/** A refresher over a temporary repository, recording what it saves, posts, audits and asks. */
function setup(
  repoPath: string,
  judge?: (ask: JudgeAsk) => Promise<JudgeAnswer[]>,
  extra: Partial<ScopeRefreshDeps> = {},
) {
  const project: Project = {
    slug: "app",
    name: "App",
    repos: [{ name: "web", path: repoPath, github: "o/web" }],
  };
  const saved: Card[] = [];
  const comments: Array<{ card: string; body: string }> = [];
  const audits: Array<{ card: string; summary: string; before: Card }> = [];
  const statuses: Array<{ card: string; status: CardStatus }> = [];
  const asked: JudgeAsk[] = [];
  const refresher = new ScopeRefresher({
    db: new Db(":memory:"),
    save: async (_p, c) => {
      saved.push(c);
    },
    comment: async (_p, c, body) => {
      comments.push({ card: c.id, body });
    },
    audit: (_p, id, summary, before) => audits.push({ card: id, summary, before }),
    setStatus: async (_p, c, status) => {
      statuses.push({ card: c.id, status });
    },
    judge: judge
      ? async (ask) => {
          asked.push(ask);
          return judge(ask);
        }
      : undefined,
    note: () => {},
    warn: () => {},
    ...extra,
  });
  return { project, refresher, saved, comments, audits, statuses, asked };
}

const decide = (id: string, choice: string): JudgeAnswer => ({
  id,
  verdict: "decide",
  choice,
  rationale: "the content went there",
  confidence: "high",
  reversalCost: "low",
  door: "two-way",
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
}

describe("write scopes follow the code (FIX-107)", () => {
  it("writes the folder a later merge split a file into, and says so on the card (HEART-114)", async () => {
    const r = tempRepo("refresher-split");
    r.write("src/big.ts", text(lines("alpha", 15), lines("beta", 15)));
    r.commit("init");
    r.remove("src/big.ts");
    r.write("src/big/alpha.ts", text(lines("alpha", 15)));
    r.write("src/big/beta.ts", text(lines("beta", 15)));
    r.commit("split big.ts into modules");
    const t = setup(r.dir);
    const before = card({ id: "A-1", writeScope: ["src/big.ts", "src/new.ts"] });

    const [after] = await t.refresher.refreshAll(t.project, [before], new Set(["ready"]));

    expect(after?.writeScope).toEqual(["src/big/**", "src/new.ts"]);
    expect(t.saved.map((c) => c.writeScope)).toEqual([after?.writeScope]);
    expect(t.comments).toHaveLength(1);
    expect(t.comments[0]?.body).toContain("src/big.ts: moved by a merge to src/big/**");
    expect(t.audits).toEqual([{ card: "A-1", summary: expect.stringContaining("src/big.ts"), before }]);
  });

  it("refreshes a card once per default branch commit", async () => {
    const r = tempRepo("refresher-once");
    r.write("src/a.ts", text(lines("alpha", 10)));
    r.commit("init");
    r.git("mv", "src/a.ts", "src/b.ts");
    r.commit("rename");
    const t = setup(r.dir);
    const [after] = await t.refresher.refreshAll(
      t.project,
      [card({ id: "A-1", writeScope: ["src/a.ts"] })],
      new Set(["ready"]),
    );
    if (!after) throw new Error("no card");
    await t.refresher.refreshAll(t.project, [after], new Set(["ready"]));
    expect(t.saved).toHaveLength(1);
    expect(after.writeScope).toEqual(["src/b.ts"]);
  });

  it("drops a changelog a release assembles and a path deleted with no successor", async () => {
    const r = tempRepo("refresher-drop");
    r.write("brain/CHANGELOG.md", "# Changelog\n");
    r.write("brain/changelog.d/X-1.md", "### Added\n- x\n");
    r.write("src/gone.ts", text(lines("gone", 10)));
    r.write("src/a.ts", text(lines("alpha", 10)));
    r.commit("init");
    r.remove("src/gone.ts");
    r.commit("delete gone.ts");
    const t = setup(r.dir);
    const [after] = await t.refresher.refreshAll(
      t.project,
      [card({ id: "A-1", status: "backlog", writeScope: ["brain/CHANGELOG.md", "src/gone.ts", "src/a.ts"] })],
      new Set(["backlog", "ready"]),
    );
    expect(after?.writeScope).toEqual(["src/a.ts"]);
    expect(t.audits).toHaveLength(1);
  });

  it("leaves cards of other statuses alone", async () => {
    const r = tempRepo("refresher-status");
    r.write("src/gone.ts", text(lines("gone", 10)));
    r.write("src/a.ts", text(lines("alpha", 10)));
    r.commit("init");
    r.remove("src/gone.ts");
    r.commit("delete");
    const t = setup(r.dir);
    const running = card({ id: "A-1", status: "in_progress", writeScope: ["src/gone.ts", "src/a.ts"] });
    expect(await t.refresher.refreshAll(t.project, [running], new Set(["ready"]))).toEqual([running]);
    expect(t.saved).toEqual([]);
  });

  it("asks the judge when a ready card's only path is gone, holds it meanwhile and widens nothing", async () => {
    const r = tempRepo("refresher-empty");
    r.write("src/gone.ts", text(lines("gone", 10)));
    r.commit("init");
    r.remove("src/gone.ts");
    r.write("src/other.ts", text(lines("other", 10)));
    r.commit("delete");
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => {
      release = res;
    });
    const t = setup(r.dir, async (ask) => {
      await gate;
      return [
        decide(
          ask.questions[0]?.id ?? "",
          "Block the card until the head or the user gives it a new write scope",
        ),
      ];
    });
    const before = card({ id: "A-1", writeScope: ["src/gone.ts"] });

    const [after] = await t.refresher.refreshAll(t.project, [before], new Set(["ready"]));

    expect(after).toEqual(before);
    expect(t.refresher.pending("app", "A-1")).toBe(true);
    release();
    await until(() => !t.refresher.pending("app", "A-1"));
    expect(t.asked[0]?.questions[0]?.id).toBe("empty");
    expect(t.statuses).toEqual([{ card: "A-1", status: "blocked" }]);
    expect(t.saved).toEqual([]);
  });

  it("never rewrites a card closed while its refresh ran, nor posts on it (FIX-131)", async () => {
    const r = tempRepo("refresher-closed");
    r.write("src/a.ts", text(lines("alpha", 10)));
    r.commit("init");
    r.git("mv", "src/a.ts", "src/b.ts");
    r.commit("rename");
    const listed = card({ id: "A-1", writeScope: ["src/a.ts"] });
    const done = { ...listed, status: "done" as const };
    const t = setup(r.dir, undefined, { current: () => done });

    expect(await t.refresher.refreshAll(t.project, [listed], new Set(["ready"]))).toEqual([done]);
    expect(t.saved).toEqual([]);
    expect(t.comments).toEqual([]);
    expect(t.audits).toEqual([]);
  });

  it("refreshes only the write scope of the card as it is now, never its status from the list (FIX-131)", async () => {
    const r = tempRepo("refresher-current");
    r.write("src/a.ts", text(lines("alpha", 10)));
    r.commit("init");
    r.git("mv", "src/a.ts", "src/b.ts");
    r.commit("rename");
    const listed = card({ id: "A-1", writeScope: ["src/a.ts"] });
    const t = setup(r.dir, undefined, { current: () => ({ ...listed, status: "blocked" }) });

    await t.refresher.refreshAll(t.project, [listed], new Set(["ready"]));

    expect(t.saved.map((c) => [c.status, c.writeScope])).toEqual([["blocked", ["src/b.ts"]]]);
  });

  it("skips closed cards whatever statuses it is asked for (FIX-131)", async () => {
    const r = tempRepo("refresher-closed-statuses");
    r.write("src/a.ts", text(lines("alpha", 10)));
    r.commit("init");
    r.git("mv", "src/a.ts", "src/b.ts");
    r.commit("rename");
    const t = setup(r.dir);
    const cancelled = card({ id: "A-1", status: "cancelled", writeScope: ["src/a.ts"] });

    await t.refresher.refreshAll(t.project, [cancelled], new Set(["cancelled", "done"]));

    expect(t.saved).toEqual([]);
  });

  it("does not block a card the judge was asked about once it is closed (FIX-131)", async () => {
    const r = tempRepo("refresher-closed-judge");
    r.write("src/gone.ts", text(lines("gone", 10)));
    r.commit("init");
    r.remove("src/gone.ts");
    r.write("src/other.ts", text(lines("other", 10)));
    r.commit("delete");
    const before = card({ id: "A-1", writeScope: ["src/gone.ts"] });
    let current: Card = before;
    const t = setup(
      r.dir,
      async (ask) => {
        current = { ...before, status: "done" };
        return [
          decide(
            ask.questions[0]?.id ?? "",
            "Block the card until the head or the user gives it a new write scope",
          ),
        ];
      },
      { current: () => current },
    );

    await t.refresher.refreshAll(t.project, [before], new Set(["ready"]));
    await until(() => !t.refresher.pending("app", "A-1"));

    expect(t.statuses).toEqual([]);
    expect(t.comments).toEqual([]);
  });

  it("applies the judge's choice for a path whose successor is ambiguous", async () => {
    const r = tempRepo("refresher-ambiguous");
    r.write("src/mixed.ts", text(lines("alpha", 10)));
    r.write("src/a.ts", text(lines("keep", 10)));
    r.commit("init");
    r.remove("src/mixed.ts");
    r.write("src/part.ts", text(lines("alpha", 3), lines("fresh", 7)));
    r.commit("rewrite");
    const t = setup(r.dir, async (ask) => [decide("p1", ask.questions[0]?.options[0] ?? "")]);

    await t.refresher.refreshAll(
      t.project,
      [card({ id: "A-1", writeScope: ["src/mixed.ts", "src/a.ts"] })],
      new Set(["ready"]),
    );
    await until(() => t.saved.length > 0);

    expect(t.asked[0]?.questions[0]?.options[0]).toBe("Replace it with src/part.ts");
    expect(t.saved[0]?.writeScope).toEqual(["src/part.ts", "src/a.ts"]);
    expect(t.comments[0]?.body).toContain("decided by the judge");
  });

  it("keeps an ambiguous path as it was when the judge does not decide", async () => {
    const r = tempRepo("refresher-undecided");
    r.write("src/mixed.ts", text(lines("alpha", 10)));
    r.commit("init");
    r.remove("src/mixed.ts");
    r.write("src/part.ts", text(lines("alpha", 3), lines("fresh", 7)));
    r.commit("rewrite");
    const t = setup(r.dir, async () => [{ id: "p1", verdict: "user", why: "unclear" }]);

    await t.refresher.refreshAll(
      t.project,
      [card({ id: "A-1", writeScope: ["src/mixed.ts"] })],
      new Set(["ready"]),
    );
    await until(() => !t.refresher.pending("app", "A-1"));

    expect(t.saved).toEqual([]);
    expect(t.comments[0]?.body).toContain("left as it was");
  });
});

describe("one refresh pass (FIX-117)", () => {
  it("reads a path two cards share once", async () => {
    const reads: string[] = [];
    let opened = 0;
    const t = setup("/nowhere", undefined, {
      head: async () => ({ ref: "origin/main", sha: "a".repeat(40) }),
      history: async () => {
        opened++;
        return {
          assembled: () => false,
          fate: async (path): Promise<PathFate> => {
            reads.push(path);
            return path === "src/shared.ts"
              ? { kind: "moved", to: ["src/shared/a.ts"] }
              : { kind: "unchanged" };
          },
        };
      },
    });
    const cards = [
      card({ id: "A-1", writeScope: ["src/shared.ts", "src/a.ts"] }),
      card({ id: "A-2", writeScope: ["src/shared.ts", "src/b.ts"] }),
    ];

    const after = await t.refresher.refreshAll(t.project, cards, new Set(["ready"]));

    expect(reads.filter((p) => p === "src/shared.ts")).toHaveLength(1);
    expect(opened).toBe(1);
    expect(after.map((c) => c.writeScope)).toEqual([
      ["src/shared/a.ts", "src/a.ts"],
      ["src/shared/a.ts", "src/b.ts"],
    ]);
  });

  it("reads it again in the next pass", async () => {
    const reads: string[] = [];
    let sha = "a".repeat(40);
    const t = setup("/nowhere", undefined, {
      head: async () => ({ ref: "origin/main", sha }),
      history: async () => ({
        assembled: () => false,
        fate: async (path): Promise<PathFate> => {
          reads.push(path);
          return { kind: "unchanged" };
        },
      }),
    });
    const cards = [card({ id: "A-1", writeScope: ["src/shared.ts"] })];

    await t.refresher.refreshAll(t.project, cards, new Set(["ready"]));
    sha = "b".repeat(40);
    await t.refresher.refreshAll(t.project, cards, new Set(["ready"]));

    expect(reads).toEqual(["src/shared.ts", "src/shared.ts"]);
  });
});

/** Today's successors of a file HEART-106 split: the modules of its folder in this repository (tests left out). */
function successorsOf(folder: string): string[] {
  return readdirSync(join(__dirname, "..", folder))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .sort()
    .map((f) => `apps/heart/src/${folder}/${f}`);
}

const HEART = "apps/heart/src/heart.ts";
const RUNNER = "apps/heart/src/pipeline/runner.ts";

/** A refresher whose default branch split heart.ts and runner.ts as HEART-106 did. */
function splitSetup(judge?: (ask: JudgeAsk) => Promise<JudgeAnswer[]>) {
  const heart = successorsOf("heart");
  const runner = successorsOf("pipeline/runner");
  const history = fakeHistory({
    [HEART]: { kind: "split", into: heart },
    [RUNNER]: { kind: "split", into: runner },
  });
  const t = setup("/unused", judge, {
    history: async () => history,
    head: async () => ({ ref: "origin/main", sha: "a".repeat(40) }),
  });
  return { ...t, heart, runner };
}

describe("expanded write scopes are narrowed (HEART-114)", () => {
  it("narrows every successor of a split file to those the card names, keeping its other paths", async () => {
    const t = splitSetup();
    expect(t.heart).toContain("apps/heart/src/heart/card-changes.ts");
    expect(t.runner.length).toBeGreaterThan(1);
    const before = card({
      id: "A-1",
      acceptance: ["The refresh in card-changes.ts and pipeline/runner/merging.ts narrows scopes"],
      writeScope: [HEART, ...t.heart, RUNNER, ...t.runner, "docs/architecture.md"],
    });

    const [after] = await t.refresher.refreshAll(t.project, [before], new Set(["ready"]));

    expect(after?.writeScope).toEqual([
      HEART,
      "apps/heart/src/heart/card-changes.ts",
      RUNNER,
      "apps/heart/src/pipeline/runner/merging.ts",
      "docs/architecture.md",
    ]);
    expect(t.audits).toEqual([
      { card: "A-1", summary: expect.stringContaining("narrowed to what the card names"), before },
    ]);
    expect(t.comments[0]?.body).toContain("apps/heart/src/heart/**: narrowed to what the card names");
  });

  it("keeps the folder provisionally when the card names no successor, and narrows once", async () => {
    const t = splitSetup();
    const before = card({ id: "A-2", acceptance: ["works"], writeScope: [HEART, ...t.heart] });

    const [after] = await t.refresher.refreshAll(t.project, [before], new Set(["ready"]));
    expect(after?.writeScope).toEqual([HEART, "apps/heart/src/heart/**"]);
    expect(t.refresher.families("app", "A-2")).toEqual([
      { glob: "apps/heart/src/heart/**", members: t.heart },
    ]);

    // A second refresh changes nothing: the one-off runs once and the folder is never listed again.
    const again = await t.refresher.refreshAll(t.project, [after ?? before], new Set(["ready"]));
    expect(again[0]?.writeScope).toEqual([HEART, "apps/heart/src/heart/**"]);
    expect(t.saved).toHaveLength(1);
  });

  it("has the judge narrow a provisional folder when the card starts, and records its reason", async () => {
    const t = splitSetup(async (ask) =>
      ask.questions.map((q) => ({
        ...decide(q.id, "Narrow to: apps/heart/src/heart/actions.ts, cards.ts"),
        rationale: "the card changes head actions",
      })),
    );
    const [ready] = await t.refresher.refreshAll(
      t.project,
      [card({ id: "A-3", writeScope: [HEART, ...t.heart, "docs/a.md"] })],
      new Set(["ready"]),
    );
    if (!ready) throw new Error("no card");

    const start = await t.refresher.narrowAtStart(t.project, ready);
    expect(start.writeScope).toEqual(ready.writeScope);
    expect(t.refresher.pending("app", "A-3")).toBe(true);
    await until(() => !t.refresher.pending("app", "A-3"));

    const last = t.saved.at(-1);
    expect(last?.writeScope).toEqual([
      HEART,
      "apps/heart/src/heart/actions.ts",
      "apps/heart/src/heart/cards.ts",
      "docs/a.md",
    ]);
    expect(t.asked[0]?.questions[0]?.kind).toBe("write-scope");
    expect(t.comments.at(-1)?.body).toContain("decided by the judge: the card changes head actions");
    expect(t.audits.at(-1)?.summary).toContain("the card changes head actions");
    expect(t.refresher.families("app", "A-3")).toEqual([]);
    // The next refresh keeps the judge's narrowing: the split's folder is never listed again.
    const [later] = await t.refresher.refreshAll(t.project, [last ?? ready], new Set(["ready"]));
    expect(later?.writeScope).toEqual(last?.writeScope);
  });

  it("keeps the folder when the judge names a path outside it", async () => {
    const t = splitSetup(async (ask) =>
      ask.questions.map((q) => decide(q.id, "Narrow to: src/elsewhere.ts")),
    );
    const [ready] = await t.refresher.refreshAll(
      t.project,
      [card({ id: "A-4", writeScope: [HEART, ...t.heart] })],
      new Set(["ready"]),
    );
    if (!ready) throw new Error("no card");
    await t.refresher.narrowAtStart(t.project, ready);
    await until(() => !t.refresher.pending("app", "A-4"));
    expect(t.saved.at(-1)?.writeScope).toEqual([HEART, "apps/heart/src/heart/**"]);
    expect(t.comments.at(-1)?.body).toContain("The judge did not narrow");
  });

  it("narrows by the card's text at start without asking the judge", async () => {
    const t = splitSetup(async () => {
      throw new Error("not asked");
    });
    const [ready] = await t.refresher.refreshAll(
      t.project,
      [card({ id: "A-5", writeScope: [HEART, ...t.heart] })],
      new Set(["ready"]),
    );
    if (!ready) throw new Error("no card");
    const start = await t.refresher.narrowAtStart(t.project, { ...ready, acceptance: ["digest.ts changes"] });
    expect(start.writeScope).toEqual([HEART, "apps/heart/src/heart/digest.ts"]);
    expect(t.asked).toEqual([]);
  });
});
