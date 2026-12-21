import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { CardIds } from "../db/card-ids";
import { Db } from "../db/database";
import { frozenContracts, isReady } from "../scheduler/select";
import {
  branchWork,
  checkPieces,
  type ReplanDeps,
  readSplit,
  replanCard,
  siblingOwner,
  splitBrief,
} from "./replan";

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
    db,
    now: () => new Date("2026-12-10T00:00:00Z"),
    warn: () => {},
  };
  return { backend, deps, fake, audits, cached, db };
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

  it("treats an answer of one piece as a card that cannot be split, changing nothing (boros#1703)", async () => {
    const big = card({ id: "APP-7", writeScope: files(0, 6) });
    const t = setup([block([{ title: "All of it", acceptance: ["a"], writeScope: files(0, 6) }])]);
    await t.backend.createCard(project, big);

    const r = await replanCard(t.deps, project, big, 3, "too wide");

    expect(r).toEqual({ ok: false, reason: expect.stringContaining("no smaller split"), unsplittable: true });
    // Asked once: one piece is an answer, not a mistake to correct.
    expect(t.fake.sent).toHaveLength(1);
    expect(await t.backend.listCards(project)).toEqual([{ ...big, issue: expect.anything() }]);
    expect(t.audits).toEqual([]);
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

describe("a split card's sibling pieces (FIX-222)", () => {
  async function split() {
    const big = card({ id: "APP-7", writeScope: ["src/a.ts", "src/b.ts", "lib/**"] });
    const t = setup([
      block([
        { title: "A", acceptance: ["a"], writeScope: ["src/a.ts"] },
        { title: "B", acceptance: ["b"], writeScope: ["src/b.ts", "lib/**"] },
      ]),
    ]);
    await t.backend.createCard(project, big);
    await replanCard(t.deps, project, big, 2, "too wide");
    return t;
  }

  it("keeps the kept card's sibling pieces and the files that moved to them", async () => {
    const t = await split();
    expect(readSplit(t.db, "app", "APP-7")).toEqual({
      from: "APP-7",
      siblings: [{ id: "APP-8", writeScope: ["src/b.ts", "lib/**"] }],
    });
    expect(readSplit(t.db, "app", "APP-8")?.siblings).toEqual([{ id: "APP-7", writeScope: ["src/a.ts"] }]);
  });

  it("lists them in a brief section that says to leave their files alone or restore them", async () => {
    const t = await split();
    const record = readSplit(t.db, "app", "APP-7");
    if (!record) throw new Error("no split record");
    const brief = splitBrief(record, "APP-7");
    expect(brief).toContain("## Sibling pieces of this card's split");
    expect(brief).toContain("- APP-8: src/b.ts, lib/**");
    expect(brief).toContain("Leave those files alone");
    expect(brief).toContain("restore them to the merge base's version");
  });

  it("names the sibling that owns a file outside the card's own scope", async () => {
    const t = await split();
    const record = readSplit(t.db, "app", "APP-7");
    if (!record) throw new Error("no split record");
    const owner = siblingOwner(record, { repo: "web", writeScope: ["src/a.ts"] });
    expect(owner("lib/x/y.ts")).toBe("APP-8");
    expect(owner("src/b.ts")).toBe("APP-8");
    expect(owner("src/a.ts")).toBeNull();
    expect(owner("docs/other.md")).toBeNull();
  });

  it("keeps nothing for a card that was never split", () => {
    const t = setup([]);
    expect(readSplit(t.db, "app", "APP-7")).toBeNull();
  });
});

describe("a split never gives a file to two pieces (boros#1299)", () => {
  // A card of 21 entries split at a cap of 12.
  const wide = () => card({ id: "APP-7", writeScope: files(0, 21) });

  it("rejects a split answer that repeats a file without an owner, and saves one whose pieces share nothing", async () => {
    const repeated = block([
      { title: "A", acceptance: ["a"], writeScope: files(0, 11) },
      { title: "B", acceptance: ["b"], writeScope: [...files(10, 21)] },
    ]);
    const clean = block([
      { title: "A", acceptance: ["a"], writeScope: files(0, 10) },
      { title: "B", acceptance: ["b"], writeScope: files(10, 21) },
    ]);
    const t = setup([repeated, clean]);
    const big = wide();
    await t.backend.createCard(project, big);

    const r = await replanCard(t.deps, project, big, 12, "above the cap");

    expect(t.fake.sent[1]).toContain("pieces 1 and 2 both write src/mod/f10.ts");
    expect(r.ok).toBe(true);
    const pieces = r.ok ? r.pieces : [];
    const all = pieces.flatMap((p) => p.writeScope);
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(files(0, 21));
  });

  it("does not count the files the branch already changed toward the first piece's cap", () => {
    const big = wide();
    const pieces = [
      { title: "A", acceptance: ["a"], writeScope: files(0, 15) },
      { title: "B", acceptance: ["b"], writeScope: files(15, 21) },
    ];
    expect(checkPieces(big, pieces, 12)).toContain("piece 1 has 15 write scope entries, above 12");
    expect(checkPieces(big, pieces, 12, undefined, files(0, 4))).toBeNull();
  });

  it("refuses a file in two pieces unless one marks it shared with the other as its owner", () => {
    const big = wide();
    const both = (shared?: Array<{ entry: string; owner: number }>) => [
      { title: "A", acceptance: ["a"], writeScope: files(0, 11) },
      { title: "B", acceptance: ["b"], writeScope: files(10, 21), ...(shared ? { shared } : {}) },
    ];
    expect(checkPieces(big, both(), 12)).toContain("pieces 1 and 2 both write src/mod/f10.ts");
    expect(checkPieces(big, both([{ entry: "src/mod/f10.ts", owner: 1 }]), 12)).toBeNull();
    expect(checkPieces(big, both([{ entry: "src/mod/f10.ts", owner: 2 }]), 12)).toContain(
      "is not another piece",
    );
  });

  it("refuses a file one piece names and another piece's glob covers", () => {
    const big = card({ id: "APP-7", writeScope: ["lib/**", "src/a.ts"] });
    expect(
      checkPieces(
        big,
        [
          { title: "A", acceptance: ["a"], writeScope: ["lib/x.ts", "src/a.ts"] },
          { title: "B", acceptance: ["b"], writeScope: ["lib/**"] },
        ],
        5,
      ),
    ).toContain("pieces 1 and 2 both write lib/x.ts");
  });

  it("keeps a shared file's owner in the sharing piece's split record and brief", async () => {
    const big = card({ id: "APP-7", writeScope: ["src/a.ts", "src/b.ts", "src/c.ts"] });
    const t = setup([
      block([
        { title: "A", acceptance: ["a"], writeScope: ["src/a.ts", "src/c.ts"] },
        {
          title: "B",
          acceptance: ["b"],
          writeScope: ["src/b.ts", "src/c.ts"],
          shared: [{ entry: "src/c.ts", owner: 1 }],
        },
      ]),
    ]);
    await t.backend.createCard(project, big);
    await replanCard(t.deps, project, big, 2, "too wide");
    const record = readSplit(t.db, "app", "APP-8");
    expect(record?.shared).toEqual([{ entry: "src/c.ts", owner: "APP-7" }]);
    expect(record ? splitBrief(record, "APP-8") : "").toContain("src/c.ts (owned by APP-7)");
  });
});

describe("splitting a card whose branch already holds work (boros#1299)", () => {
  /** APP-7's branch changes X (src/x.ts) and Y (src/y.ts); the session gives Y to the second piece. */
  async function splitWithWork() {
    const big = card({ id: "APP-7", writeScope: ["src/x.ts", "src/y.ts", "src/z.ts", "src/w.ts"] });
    const t = setup([
      block([
        { title: "Consumer", acceptance: ["x"], writeScope: ["src/x.ts", "src/w.ts"] },
        { title: "Settings page", acceptance: ["y"], writeScope: ["src/y.ts", "src/z.ts"] },
      ]),
    ]);
    t.deps.branchFiles = async () => ["src/x.ts", "src/y.ts", "docs/outside.md"];
    await t.backend.createCard(project, big);
    const r = await replanCard(t.deps, project, big, 3, "too wide");
    const record = readSplit(t.db, "app", "APP-7");
    if (!record) throw new Error("no split record");
    return { t, r, record, brief: splitBrief(record, "APP-7") };
  }

  it("puts X and Y in the piece that inherits the branch, and the brief keeps their work and names what the later piece adds", async () => {
    const { t, r, brief } = await splitWithWork();
    expect(r.ok).toBe(true);
    expect(t.backend.cards.get("app/APP-7")?.writeScope).toEqual(["src/x.ts", "src/w.ts", "src/y.ts"]);
    expect(t.backend.cards.get("app/APP-8")?.writeScope).toEqual(["src/z.ts"]);
    expect(t.fake.sent[0]).toContain("already changes these files: src/x.ts, src/y.ts");
    expect(brief).toContain(
      "The existing work on these files is kept and is this piece's own: src/x.ts, src/y.ts",
    );
    expect(brief).toContain("- APP-8 (Settings page): src/z.ts");
  });

  it("never tells the inheriting piece's fang to restore or delete files already changed on the branch", async () => {
    const { brief } = await splitWithWork();
    expect(brief).not.toMatch(/restore them|git checkout|merge base|delete a file/i);
  });

  it("never restores a kept file as a sibling's", async () => {
    const { record } = await splitWithWork();
    expect(record.kept).toEqual(["src/x.ts", "src/y.ts"]);
    expect(
      siblingOwner(record, { repo: "web", writeScope: ["src/x.ts", "src/w.ts", "src/y.ts"] })("src/y.ts"),
    ).toBeNull();
  });

  it("shares a later piece's glob over a kept file with the first piece instead of refusing the split", async () => {
    const big = card({ id: "APP-7", writeScope: ["src/x.ts", "lib/**"] });
    const t = setup([
      block([
        { title: "A", acceptance: ["a"], writeScope: ["src/x.ts"] },
        { title: "B", acceptance: ["b"], writeScope: ["lib/**"] },
      ]),
    ]);
    t.deps.branchFiles = async () => ["lib/kept.ts"];
    await t.backend.createCard(project, big);
    const r = await replanCard(t.deps, project, big, 3, "too wide");
    expect(r.ok).toBe(true);
    expect(t.backend.cards.get("app/APP-7")?.writeScope).toEqual(["src/x.ts", "lib/kept.ts"]);
    expect(readSplit(t.db, "app", "APP-8")?.shared).toEqual([{ entry: "lib/**", owner: "APP-7" }]);
  });

  it("asks again, creating no card, when a later piece listed only files the branch already changed", async () => {
    const big = card({ id: "APP-7", writeScope: ["src/x.ts", "src/y.ts", "src/z.ts"] });
    const t = setup([
      block([
        { title: "A", acceptance: ["a"], writeScope: ["src/x.ts", "src/z.ts"] },
        { title: "B", acceptance: ["b"], writeScope: ["src/y.ts"] },
      ]),
      block([
        { title: "A", acceptance: ["a", "b"], writeScope: ["src/x.ts", "src/y.ts"] },
        { title: "C", acceptance: ["c"], writeScope: ["src/z.ts"] },
      ]),
    ]);
    t.deps.branchFiles = async () => ["src/y.ts"];
    await t.backend.createCard(project, big);
    const r = await replanCard(t.deps, project, big, 2, "too wide");
    expect(r.ok).toBe(true);
    expect(t.fake.sent[1]).toContain("piece 2 has no write scope left");
    expect(t.backend.cards.get("app/APP-7")?.writeScope).toEqual(["src/x.ts", "src/y.ts"]);
    expect(t.backend.cards.get("app/APP-8")?.title).toBe("C");
    expect(t.backend.cards.get("app/APP-8")?.writeScope).toEqual(["src/z.ts"]);
    expect(t.backend.cards.has("app/APP-9")).toBe(false);
  });

  it("splits a card without a branch as before: the same pieces, records and brief", async () => {
    const big = card({ id: "APP-7", writeScope: ["src/a.ts", "src/b.ts", "lib/**"] });
    const t = setup([
      block([
        { title: "A", acceptance: ["a"], writeScope: ["src/a.ts"] },
        { title: "B", acceptance: ["b"], writeScope: ["src/b.ts", "lib/**"] },
      ]),
    ]);
    await t.backend.createCard(project, big);
    await replanCard(t.deps, project, big, 2, "too wide");

    expect(t.backend.cards.get("app/APP-7")?.writeScope).toEqual(["src/a.ts"]);
    expect(t.backend.cards.get("app/APP-8")?.writeScope).toEqual(["src/b.ts", "lib/**"]);
    const record = readSplit(t.db, "app", "APP-7");
    expect(record).toEqual({
      from: "APP-7",
      siblings: [{ id: "APP-8", writeScope: ["src/b.ts", "lib/**"] }],
    });
    expect(record ? splitBrief(record, "APP-7") : "").toBe(
      [
        "## Sibling pieces of this card's split",
        "APP-7 was split into smaller cards (replan); APP-7 is one piece. These files moved to its sibling pieces, which implement them in their own runs:",
        "- APP-8: src/b.ts, lib/**",
        "Leave those files alone. If your branch already changed them (an earlier run did the whole card), restore them to the merge base's version, `git checkout $(git merge-base HEAD <default branch>) -- <file>` (or delete a file the merge base lacks), rather than finishing their work here. boros restores them by itself otherwise.",
      ].join("\n"),
    );
  });

  it("reads the files a card's recorded branch changed since it left the default branch", async () => {
    const repo = tempDir("replan-branch");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@t");
    git("commit", "-q", "--allow-empty", "-m", "init");
    git("checkout", "-q", "-b", "feat/APP-7");
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/x.ts"), "x\n");
    writeFileSync(join(repo, "src/y.ts"), "y\n");
    git("add", "-A");
    git("commit", "-q", "-m", "work");
    git("checkout", "-q", "main");
    const db = new Db(":memory:");
    const big = card({ id: "APP-7", writeScope: ["src/**"] });
    const p: Project = { ...project, repos: [{ name: "web", path: repo, github: "o/web" }] };
    expect(await branchWork(db, p, big, () => {})).toEqual([]);
    db.kvSet("branch:app/APP-7", "feat/APP-7");
    expect(await branchWork(db, p, big, () => {})).toEqual(["src/x.ts", "src/y.ts"]);
  });
});

describe("a replan for a caller with limits (nightly grooming, ADR 0104)", () => {
  const halves = [
    { title: "A", acceptance: ["a"], writeScope: files(0, 2) },
    { title: "B", acceptance: ["b"], writeScope: files(2, 4) },
  ];
  const thirds = [
    { title: "A", acceptance: ["a"], writeScope: files(0, 2) },
    { title: "B", acceptance: ["b"], writeScope: files(2, 3) },
    { title: "C", acceptance: ["c"], writeScope: files(3, 4) },
  ];

  it("refuses an answer with more pieces than it may make, asks again and creates no card", async () => {
    const big = card({ id: "APP-7", writeScope: files(0, 4) });
    const t = setup([block(thirds), block(thirds)]);
    await t.backend.createCard(project, big);

    const r = await replanCard({ ...t.deps, maxPieces: 2 }, project, big, 3, "too large");

    expect(r).toEqual({ ok: false, reason: "the split has 3 pieces, and at most 2 may be made now" });
    expect(t.fake.sent[0]).toContain("Give at most 2 pieces");
    expect(t.fake.sent[1]).toContain("at most 2 may be made now");
    expect(await t.backend.listCards(project)).toHaveLength(1);
    expect(t.audits).toEqual([]);
  });

  it("saves a corrected answer within the limit", async () => {
    const big = card({ id: "APP-7", writeScope: files(0, 4) });
    const t = setup([block(thirds), block(halves)]);
    await t.backend.createCard(project, big);

    const r = await replanCard({ ...t.deps, maxPieces: 2 }, project, big, 3, "too large");

    expect(r.ok).toBe(true);
    expect(await t.backend.listCards(project)).toHaveLength(2);
  });

  it("leaves a dependent the caller may not move depending on the split card", async () => {
    const big = card({ id: "APP-7", writeScope: files(0, 4) });
    const t = setup([block(halves)]);
    await t.backend.createCard(project, big);
    await t.backend.createCard(project, card({ id: "APP-8", status: "review", dependsOn: ["APP-7"] }));
    await t.backend.createCard(project, card({ id: "APP-9", dependsOn: ["APP-7"] }));

    const r = await replanCard(
      { ...t.deps, moves: (c) => c.status === "ready" },
      project,
      big,
      3,
      "too large",
    );

    expect(r).toMatchObject({ ok: true, dependents: ["APP-9"] });
    expect(t.backend.cards.get("app/APP-8")?.dependsOn).toEqual(["APP-7"]);
    expect(t.backend.cards.get("app/APP-9")?.dependsOn).toEqual(["APP-10"]);
    expect(t.audits.map((a) => a.card)).not.toContain("APP-8");
  });

  it("keeps the pieces of a backlog card in the backlog, in its lane, for a caller that never promotes", async () => {
    const parked = card({ id: "APP-7", status: "backlog", backlog: "near-term", writeScope: files(0, 4) });
    const t = setup([block(halves)]);
    await t.backend.createCard(project, parked);

    const r = await replanCard({ ...t.deps, keepParked: true }, project, parked, 3, "too large");

    expect(r.ok).toBe(true);
    expect(t.backend.cards.get("app/APP-7")).toMatchObject({ status: "backlog", backlog: "near-term" });
    expect(t.backend.cards.get("app/APP-8")).toMatchObject({
      status: "backlog",
      backlog: "near-term",
      dependsOn: ["APP-7"],
    });
  });

  it("creates and changes nothing when the user parked the card long-term while it was being split (ADR 0109)", async () => {
    const waiting = card({ id: "APP-7", status: "backlog", backlog: "near-term", writeScope: files(0, 4) });
    const t = setup([block(halves)]);
    await t.backend.createCard(project, waiting);
    // The replan session is slow: the user moves the card before it answers.
    const send = t.deps.sessions.send;
    const sessions: ReplanDeps["sessions"] = {
      ...t.deps.sessions,
      send: (async (...args: Parameters<typeof send>) => {
        await t.backend.updateCard(project, { ...waiting, backlog: "long-term" });
        return send(...args);
      }) as ReplanDeps["sessions"]["send"],
    };

    const r = await replanCard({ ...t.deps, sessions }, project, waiting, 3, "above the cap");

    expect(r).toEqual({
      ok: false,
      reason:
        "APP-7 was moved to the long-term backlog while it was being split: only the user brings it back",
    });
    expect([...t.backend.cards.keys()]).toEqual(["app/APP-7"]);
    expect(t.backend.cards.get("app/APP-7")).toMatchObject({ backlog: "long-term", writeScope: files(0, 4) });
    expect(t.audits).toEqual([]);
  });

  it("creates and changes nothing when the caller does not admit the new cards", async () => {
    const big = card({ id: "APP-7", writeScope: files(0, 4) });
    const t = setup([block(halves)]);
    await t.backend.createCard(project, big);
    const asked: Array<[number, string]> = [];

    const r = await replanCard(
      {
        ...t.deps,
        admit: (n, at) => {
          asked.push([n, at.toISOString()]);
          return "the daily card cap is reached";
        },
      },
      project,
      big,
      3,
      "too large",
    );

    expect(r).toEqual({ ok: false, reason: "the daily card cap is reached" });
    expect(asked).toEqual([[1, "2026-12-10T00:00:00.000Z"]]);
    expect(await t.backend.listCards(project)).toEqual([{ ...big, issue: expect.anything() }]);
  });

  it("audits a piece created before the card could not be narrowed", async () => {
    const big = card({ id: "APP-7", writeScope: files(0, 4) });
    const t = setup([block(halves)]);
    await t.backend.createCard(project, big);
    t.backend.updateCard = async () => {
      throw new Error("GitHub is down");
    };

    await expect(replanCard(t.deps, project, big, 3, "too large")).rejects.toThrow(
      "it could not be narrowed: GitHub is down. Created before the failure: APP-8.",
    );
    expect(t.audits.map((a) => `${a.action} ${a.card}`)).toEqual(["create_cards APP-8"]);
  });
});
