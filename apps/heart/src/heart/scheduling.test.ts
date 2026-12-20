import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card, type CardPhase } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, replaceHeart, report, setup, stopHeart, until, waitFor } from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";
import { RateBudgetError } from "../github/client";
import { GitHub } from "../github/github";
import { Heart } from "../heart";
import type { StartOptions } from "../runtimes/types";
import { parseScope } from "../scheduler/scope";
import { lines, text } from "../scheduler/scope-refresh-testing";
import { holder, planBatch, RESERVATION_MAX_MS } from "../scheduler/select";
import { type Hold, holdLine, holdReportKey, readHoldReport } from "../scheduler/waits";

afterEach(stopHeart);

describe("a card's write scope is refreshed whenever it starts (FIX-107)", () => {
  const isJudge = (o: StartOptions) => o.instructions.includes("You are the boros judge");
  const blockIt = `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({
    answers: [
      {
        id: "empty",
        verdict: "decide",
        choice: "Block the card until the head or the user gives it a new write scope",
        rationale: "nothing is left to change",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
      {
        id: "f1",
        verdict: "decide",
        choice: "Narrow to: src/big/alpha.ts",
        rationale: "the card changes alpha",
        confidence: "high",
        reversalCost: "low",
        door: "two-way",
      },
    ],
  })}\n\`\`\``;

  /** A heart whose project merged a split of src/big.ts and a deletion of src/gone.ts after its card was planned. */
  async function plannedBeforeMerges(writeScope: string[]) {
    const fangTexts: string[] = [];
    let judged = 0;
    const t = setup({
      respond: (opts, input) => {
        if (isJudge(opts)) {
          judged++;
          return blockIt;
        }
        if (opts.level === "planner" || opts.level === "investigator") return "ok";
        fangTexts.push(`${opts.instructions}\n${input}`);
        return report("blocked");
      },
    });
    const write = (path: string, content: string) => {
      mkdirSync(dirname(join(t.code, path)), { recursive: true });
      writeFileSync(join(t.code, path), content);
    };
    write("src/big.ts", text(lines("alpha", 15), lines("beta", 15)));
    write("src/gone.ts", text(lines("gone", 10)));
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "init");
    const project = t.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("APP-1", { writeScope }),
      project: "app",
      status: "ready",
      createdAt: "2026-01-01T00:00:00Z",
    });
    await t.backend.createCard(project, card);
    rmSync(join(t.code, "src/big.ts"));
    rmSync(join(t.code, "src/gone.ts"));
    write("src/big/alpha.ts", text(lines("alpha", 15)));
    write("src/big/beta.ts", text(lines("beta", 15)));
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "split big.ts, delete gone.ts");
    return { ...t, project, fangTexts, judged: () => judged };
  }

  it("starts a card bitten by id on a project that is not eating with the successors, and says so on its log", async () => {
    const t = await plannedBeforeMerges(["src/big.ts", "src/gone.ts"]);

    // The card names none of the split's successors: it keeps src/big/** and the judge narrows it (HEART-114).
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.backend.cards.get("app/APP-1")?.writeScope.includes("src/big/alpha.ts") ?? false);
    expect(t.fangTexts).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/big/alpha.ts"]);

    // Decided, it starts at the next bite.
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.fangTexts.length > 0);

    expect(t.fangTexts[0]).toContain("src/big/alpha.ts");
    expect(t.fangTexts[0]).not.toContain("src/gone.ts");
    const log = t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    expect(log[0]).toContain("src/big.ts: moved by a merge to src/big/**");
    expect(log[0]).toContain("src/gone.ts: dropped, a merge deleted it with no successor");
    // The run ends (its fang reported blocked) before the heart stops, so it leaves no folder behind.
    await until(() => t.db.get("SELECT 1 FROM leases WHERE card_id = 'APP-1'") === undefined);
  });

  it("does not start a bitten card whose emptied scope the judge must decide", async () => {
    const t = await plannedBeforeMerges(["src/gone.ts"]);

    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.backend.cards.get("app/APP-1")?.status === "blocked");

    expect(t.judged()).toBe(1);
    expect(t.fangTexts).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/gone.ts"]);
  });
});

const ready = (id: string, writeScope: string[]) =>
  Card.parse({
    ...newCard(id, { writeScope }),
    project: "app",
    createdAt: "2026-12-09T00:00:00Z",
    status: "ready",
  });

/** X-1 runs on src/a.ts; OLD-1, aged, waits for it and reserves src/b.ts too; NEW-1 wants src/b.ts. */
function board() {
  let clock = new Date("2026-12-09T10:00:00.000Z");
  const t = setup({ replies: [] }, undefined, { now: () => clock });
  // Any overlap waits, so OLD-1 waits for X-1.
  t.settings.update({ scheduler: { sharedFileConcurrency: 1 } });
  const cards = [ready("OLD-1", ["src/a.ts", "src/b.ts"]), ready("NEW-1", ["src/b.ts"])];
  const round = (waitsOn?: Map<string, string[]>) => {
    const input = {
      ...t.heart.schedulingInput(cards),
      leased: [holder("X-1", [parseScope("src/a.ts", "web")])],
      waited: new Map([["OLD-1", 3]]),
      ...(waitsOn ? { waitsOn } : {}),
    };
    const plan = planBatch(input, 4);
    t.heart.scopeWaits.round("app", plan.waiting);
    t.heart.reservationRound("app", plan);
    return plan;
  };
  const later = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  const logs = (text: string) => t.logged.filter((l) => l.includes(text));
  return { ...t, cards, round, later, logs };
}

describe("reservations the scheduler gives up (FIX-110)", () => {
  it("releases a reservation held more than an hour, once, with a log line", () => {
    const t = board();
    expect(t.round().picked.map((c) => c.id)).toEqual([]);
    t.later(RESERVATION_MAX_MS);
    expect(t.round().picked.map((c) => c.id)).toEqual([]);
    expect(t.logs("released the reservation")).toEqual([]);

    t.later(1);
    t.round();
    expect(t.logs("released the reservation")).toEqual([
      "warn scheduler: released the reservation of OLD-1 in app, held more than an hour; other cards may take its files",
    ]);
    expect(t.heart.schedulingInput(t.cards).released).toEqual(new Set(["OLD-1"]));
    // Released, OLD-1 still waits for X-1: the release holds, and NEW-1 takes src/b.ts.
    const plan = t.round();
    expect(plan.picked.map((c) => c.id)).toEqual(["NEW-1"]);
    expect(plan.reserving).toEqual(new Set());
    expect(t.heart.schedulingInput(t.cards).released).toEqual(new Set(["OLD-1"]));
    expect(t.logs("released the reservation")).toHaveLength(1);
  });

  it("breaks a reservation cycle and logs it once", () => {
    const t = board();
    // X-1 waits on a fix that waits on NEW-1: OLD-1's reservation would never clear.
    const waits = new Map([
      ["X-1", ["FIX-9"]],
      ["FIX-9", ["NEW-1"]],
    ]);
    expect(t.round(waits).picked.map((c) => c.id)).toEqual(["NEW-1"]);
    t.round(waits);
    expect(t.logs("reservation cycle")).toEqual([
      "warn scheduler: broke a reservation cycle in app: OLD-1 waits for X-1, which waits on NEW-1; NEW-1 takes the reserved files",
    ]);
  });
});

describe("GitHub's read budget in reserve (FIX-181)", () => {
  const RESET_MS = Math.floor(Date.now() / 1000) * 1000 + 600_000;

  /** A GitHub client whose every answer reports a core budget of 40 requests left, below the reserve of 100. */
  async function lowBudget(): Promise<GitHub> {
    const fetch = async () =>
      new Response(JSON.stringify({ login: "me" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "40",
          "x-ratelimit-reset": String(RESET_MS / 1000),
          "x-ratelimit-resource": "core",
        },
      });
    const gh = GitHub.withToken("token", fetch);
    await gh.viewer();
    return gh;
  }

  async function eatingWithLowBudget() {
    let clock = new Date(RESET_MS - 600_000);
    const t = setup(
      { respond: (opts) => (opts.level === "executor" ? report("blocked") : "ok") },
      undefined,
      { now: () => clock },
    );
    const gh = await lowBudget();
    stopHeart();
    const h = new Heart({ ...t.heart.d, github: async () => gh });
    replaceHeart(h);
    const project = h.projects.get("app");
    await t.backend.createCard(project, ready("APP-1", ["src/**"]));
    let refreshed = 0;
    Object.assign(h, {
      refreshScopesInBackground: () => {
        refreshed++;
      },
    });
    h.economy.setEat("app", "eating", null);
    const later = (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    };
    const budgetNotes = () => h.notifier.list().filter((n) => n.title.startsWith("GitHub read budget low"));
    return { ...t, h, later, refreshed: () => refreshed, budgetNotes };
  }

  it("starts no card and refreshes no scope while the budget is in reserve, notifies once, and starts at the reset", async () => {
    const t = await eatingWithLowBudget();

    await t.h.tick();
    await t.h.tick();
    expect(t.h.running.size).toBe(0);
    expect(t.refreshed()).toBe(0);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect(t.budgetNotes()).toHaveLength(1);

    t.later(600_001);
    await t.h.tick();
    expect(t.h.running.has("app/APP-1")).toBe(true);
    expect(t.refreshed()).toBeGreaterThan(0);
    expect(t.budgetNotes()).toHaveLength(1);
    await waitFor("APP-1's run to end", () => t.h.running.size === 0);
  });

  it("puts a card whose start GitHub's budget refused back in Ready, with no recovery and no block", async () => {
    const t = setup({ respond: () => "ok" });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(project, ready("APP-1", ["src/**"]));
    // GitHub's card storage reads the board before it moves a card: that read is the one the budget refuses.
    const setStatus = t.backend.setStatus.bind(t.backend);
    Object.assign(t.backend, {
      setStatus: async (...args: Parameters<CardsBackend["setStatus"]>) => {
        if (args[2] === "in_progress") throw new RateBudgetError("graphql", RESET_MS);
        return setStatus(...args);
      },
    });

    expect(await t.heart.command("app", "bite", "APP-1")).toMatch(/^Next:/);
    await waitFor("APP-1's run to end", () => t.heart.running.size === 0);

    expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect(t.db.get("SELECT 1 FROM card_recovery WHERE card_id = 'APP-1'")).toBeUndefined();
    expect(t.heart.notifier.list().map((n) => n.event)).not.toContain("card.blocked");
  });
});

describe("a card whose start is in flight (FIX-192)", () => {
  /** An eating project whose APP-1 is launched and held inside freshScope, still Ready on the board. */
  async function startingFirst(second: Card) {
    const t = setup({ respond: (opts) => (opts.level === "executor" ? report("blocked") : "ok") });
    // One slot is free next to APP-1, and any overlap waits.
    t.settings.update({ scheduler: { maxAgents: 2, sharedFileConcurrency: 1 } });
    const project = t.heart.projects.get("app");
    const first = ready("APP-1", ["src/a.ts"]);
    await t.backend.createCard(project, first);
    await t.backend.createCard(project, second);
    const fresh = t.heart.freshScope.bind(t.heart);
    let release = () => {};
    const held = new Promise<null>((resolve) => {
      release = () => resolve(null);
    });
    Object.assign(t.heart, {
      freshScope: (...[p, card]: Parameters<Heart["freshScope"]>) =>
        card.id === first.id ? held : fresh(p, card),
    });
    t.heart.economy.setEat("app", "eating", null);
    t.heart.launch(project, first);
    const finish = async () => {
      // Released, APP-1 stays Ready: an eating project would start it again at once.
      t.heart.economy.setEat("app", "paused", "bask");
      release();
      await waitFor("the runs to end", () => t.heart.running.size === 0);
    };
    return { ...t, finish };
  }

  it("leaves the free slot to the next card", async () => {
    const t = await startingFirst(ready("APP-2", ["src/b.ts"]));

    await t.heart.tick();

    expect(t.heart.running.has("app/APP-2")).toBe(true);
    await t.finish();
  });

  it("still holds its files against the other cards", async () => {
    const t = await startingFirst(ready("APP-2", ["src/a.ts"]));

    await t.heart.tick();

    expect(t.heart.running.has("app/APP-2")).toBe(false);
    await t.finish();
  });
});

describe("cards in CI, the merge or a review wait share files without counting (boros#1426)", () => {
  const running = (id: string, writeScope: string[], status: Card["status"] = "in_progress") => ({
    ...ready(id, writeScope),
    status,
  });

  /** A heart whose leases and phase events the test writes itself. */
  function leases() {
    const t = setup({ replies: [] });
    const lease = (id: string, glob = "src/a.ts", project = "app") =>
      t.db.run(
        "INSERT INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
        project,
        id,
        JSON.stringify([parseScope(glob, "web")]),
        "2026-12-18T00:00:00Z",
      );
    const phase = (id: string, p: CardPhase, state: "started" | "ended", project = "app") =>
      t.heart.events.append({
        kind: "card.phase_changed",
        project,
        card: id,
        actor: p === "fang" || p === "fix" ? "fang" : p === "review" ? "chew" : "heart",
        data: { phase: p, state, attempt: 1, session: null, runtime: null, model: null },
      });
    return { ...t, lease, phase };
  }

  it("reads each leased card's open phases from the event log and lets a Ready card share their file", () => {
    const t = leases();
    for (const id of ["X-1", "Y-1", "Z-1", "W-1"]) {
      t.lease(id);
      t.phase(id, "fang", "started");
      t.phase(id, "fang", "ended");
    }
    t.phase("X-1", "merge", "started");
    t.phase("Y-1", "ci", "started");
    // Z-1 waits for its reviewer; W-1's reviewer waits for its quota reset (the pause ended the review phase).
    t.phase("Z-1", "review", "started");
    t.phase("W-1", "review", "started");
    t.phase("W-1", "review", "ended");
    t.phase("W-1", "quota", "started");
    const cards = [
      running("X-1", ["src/a.ts"], "merging"),
      running("Y-1", ["src/a.ts"]),
      running("Z-1", ["src/a.ts"], "review"),
      running("W-1", ["src/a.ts"], "review"),
      ready("NEW-1", ["src/a.ts"]),
    ];

    const input = t.heart.schedulingInput(cards);
    expect(input.leased.map((h) => [h.id, h.writing])).toEqual([
      ["X-1", false],
      ["Y-1", false],
      ["Z-1", false],
      ["W-1", false],
    ]);
    expect(planBatch(input, 4).picked.map((c) => c.id)).toEqual(["NEW-1"]);

    // Back to work (a conflict fix in the merge), X-1 writes again and counts.
    t.phase("X-1", "fang", "started");
    const again = t.heart.schedulingInput(cards);
    expect(again.leased.find((h) => h.id === "X-1")?.writing).toBeUndefined();
  });

  it("reads the phases a leased card recorded under its old id", () => {
    const t = leases();
    t.lease("app#7");
    t.db.run("INSERT INTO card_aliases (project, alias, id) VALUES ('app', 'APP-7', 'app#7')");
    t.phase("APP-7", "ci", "started");

    const input = t.heart.schedulingInput([running("app#7", ["src/a.ts"]), ready("NEW-1", ["src/a.ts"])]);

    expect(input.leased.map((h) => [h.id, h.writing])).toEqual([["app#7", false]]);
  });

  it("keeps the files another project's waiting card moves, splits or deletes its alone", () => {
    const t = leases();
    // Both projects write the same repository; O-1 and O-2 are in the merge.
    t.settings.update({ scheduler: { sharedFileConcurrency: 1 } });
    t.lease("O-1", "src/a.ts", "other");
    t.lease("O-2", "src/b.ts", "other");
    for (const id of ["O-1", "O-2"]) t.phase(id, "merge", "started", "other");
    const split = Card.parse({
      ...newCard("O-1", { title: "Split src/a.ts into modules", writeScope: ["src/a.ts"] }),
      project: "other",
      createdAt: "2026-12-09T00:00:00Z",
      status: "merging",
    });
    t.db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('other', 'O-1', 'merging', 'low', ?, ?)",
      JSON.stringify(split),
      "2026-12-18T00:00:00Z",
    );
    // O-2's branch was seen to delete src/b.ts; its card is not cached here.
    t.db.kvSet("restructures:other/O-2", JSON.stringify(["src/b.ts"]));

    const input = t.heart.schedulingInput([ready("NEW-1", ["src/a.ts"]), ready("NEW-2", ["src/b.ts"])]);
    const plan = planBatch(input, 4);

    expect(input.leased.map((h) => [h.id, h.writing])).toEqual([
      ["O-1", false],
      ["O-2", false],
    ]);
    expect(plan.picked).toEqual([]);
    expect(plan.waiting.get("NEW-1")).toContain("O-1 moves, splits or deletes src/a.ts");
    expect(plan.waiting.get("NEW-2")).toContain("O-2 moves, splits or deletes src/b.ts");
  });
});

describe("a hold nothing is fixing degrades to one slot (boros#1424)", () => {
  const ready = (id: string, writeScope: string[]) =>
    Card.parse({
      ...newCard(id, { writeScope }),
      title: `Degraded ${id}`,
      project: "app",
      status: "ready",
      createdAt: "2026-01-01T00:00:00Z",
    });

  /** Three independent Ready cards behind an open circuit breaker; a started card stays in freshScope. */
  async function behindBreaker(halfOpenAt: (now: Date) => string | null) {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = t.heart.projects.get("app");
    for (const c of [
      ready("APP-1", ["src/a.ts"]),
      ready("APP-2", ["src/b.ts"]),
      ready("APP-3", ["src/c.ts"]),
    ])
      await t.backend.createCard(project, c);
    await t.heart.cards(project);
    const now = t.heart.now();
    t.heart.d.db.kvSet(
      "safety.breaker.app",
      JSON.stringify({
        cause: "3 code failures",
        openedAt: now.toISOString(),
        halfOpenAt: halfOpenAt(now),
        coolDownMs: null,
        trial: null,
      }),
    );
    let release = () => {};
    const held = new Promise<null>((resolve) => {
      release = () => resolve(null);
    });
    Object.assign(t.heart, { freshScope: () => held });
    t.heart.economy.setEat("app", "eating", null);
    const finish = async () => {
      t.heart.economy.setEat("app", "paused", "bask");
      release();
      await waitFor("the runs to end", () => t.heart.running.size === 0);
    };
    return { ...t, finish };
  }

  it("starts one card, and only one, when the open breaker has no half-open try", async () => {
    const t = await behindBreaker(() => null);

    await t.heart.tick();
    await t.heart.tick();

    expect([...t.heart.running.keys()]).toEqual(["app/APP-1"]);
    const reported = readHoldReport(t.heart.d.db.kvGet(holdReportKey("app")));
    expect(reported?.holds.map((h) => [h.kind, h.remedy.inFlight])).toEqual([["circuit-breaker", false]]);
    expect(holdLine(reported?.holds[0] as Hold)).toContain(
      "nothing is fixing it now, so it degrades to one slot",
    );
    await t.finish();
  });

  it("still holds every card while the breaker's half-open try is due", async () => {
    const t = await behindBreaker((now) => new Date(now.getTime() + 60 * 60_000).toISOString());

    await t.heart.tick();

    expect(t.heart.running.size).toBe(0);
    const reported = readHoldReport(t.heart.d.db.kvGet(holdReportKey("app")));
    expect(reported?.holds.map((h) => [h.kind, h.remedy.inFlight, h.cards])).toEqual([
      ["circuit-breaker", true, ["APP-1", "APP-2", "APP-3"]],
    ]);
    // Held only until the half-open try, the eat waits instead of ending.
    expect(t.heart.economy.eatState("app").state).toBe("eating");
    await t.finish();
  });
});

describe("the heart's idle-with-work alert (boros#1424)", () => {
  it("notes it once to the head and adds one digest item after scheduler.idleAlertMinutes with Ready cards held", async () => {
    let clock = new Date("2026-12-18T10:00:00Z");
    const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { now: () => clock });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1", { writeScope: ["src/a.ts"] }),
        title: "Idle APP-1",
        project: "app",
        status: "ready",
        createdAt: "2026-01-01T00:00:00Z",
      }),
    );
    await t.heart.cards(project);
    // An open breaker whose half-open try is hours away holds the card: nothing starts, and the eat waits.
    t.heart.d.db.kvSet(
      "safety.breaker.app",
      JSON.stringify({
        cause: "3 code failures",
        openedAt: clock.toISOString(),
        halfOpenAt: new Date(clock.getTime() + 3 * 60 * 60_000).toISOString(),
        coolDownMs: null,
        trial: null,
      }),
    );
    const notes: string[] = [];
    Object.assign(t.heart, {
      noteForHead: (slug: string | null, note: string) => {
        if (slug === "app" && note.includes("started nothing")) notes.push(note);
      },
    });
    t.heart.economy.setEat("app", "eating", null);
    const idleItems = async () =>
      (await t.heart.digest.view("app")).items.filter((i) => i.title === "Idle with Ready work");

    await t.heart.tick();
    clock = new Date(clock.getTime() + 10 * 60_000);
    await t.heart.tick();
    expect(notes).toEqual([]);
    clock = new Date(clock.getTime() + 5 * 60_000);
    await t.heart.tick();
    clock = new Date(clock.getTime() + 5 * 60_000);
    await t.heart.tick();

    expect(t.heart.running.size).toBe(0);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("circuit breaker 15 min");
    const items = await idleItems();
    expect(items).toHaveLength(1);
    expect(items[0]?.detail).toBe(notes[0]);
  });
});

describe("long-term backlog cards are never started or promoted automatically (boros#1553, ADR 0109)", () => {
  /** A heart whose project `app` holds these cards (Ready unless given); fangs hang, so a started card stays running. */
  async function parked(
    cards: Array<Partial<Card> & { id: string }>,
    /** Tools the head calls in every turn before it answers. */
    calls?: Array<{ tool: string; input: unknown }>,
  ) {
    const fangs: string[] = [];
    const t = setup({
      inspect: (opts) => (opts.level === "planner" ? calls : undefined),
      respond: (opts) => (opts.level === "planner" || opts.level === "investigator" ? "ok" : "working"),
      hang: (opts) => {
        if (opts.level === "planner" || opts.level === "investigator") return false;
        const id = /(APP-\d+)/.exec(opts.cwd ?? "")?.[1];
        if (id && !fangs.includes(id)) fangs.push(id);
        return true;
      },
    });
    t.settings.update({ scheduler: { wavePromoteAt: 0 } });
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
    const round = async () => {
      t.heart.economy.setEat("app", "eating", null);
      await t.heart.tick();
    };
    return { ...t, project, fangs, status, round };
  }

  const longTerm = {
    status: "backlog" as const,
    backlog: "long-term" as const,
    writeScope: ["src/later/**"],
  };

  it("never promotes a long-term dependency of a Ready card and tells the head why once", async () => {
    const t = await parked([
      { id: "APP-1", dependsOn: ["APP-2"] },
      { id: "APP-2", ...longTerm },
    ]);
    await t.round();
    await t.round();
    expect(t.status("APP-2")).toBe("backlog");
    expect(t.status("APP-1")).toBe("ready");
    expect(t.fangs).toEqual([]);
    const told = t.logged.filter((l) => l.includes("APP-1 waits for APP-2, a long-term backlog card"));
    expect(told).toHaveLength(1);
  });

  it("still promotes a near-term dependency next to a long-term one", async () => {
    const t = await parked([
      { id: "APP-1", dependsOn: ["APP-2", "APP-3"] },
      { id: "APP-2", ...longTerm },
      { id: "APP-3", status: "backlog", backlog: "near-term" },
    ]);
    await t.round();
    expect(t.status("APP-3")).not.toBe("backlog");
    expect(t.status("APP-2")).toBe("backlog");
  });

  it("never promotes a long-term card with its wave", async () => {
    const t = await parked([
      { id: "APP-1", version: "v0.4", ...longTerm },
      { id: "APP-2", version: "v0.4", status: "backlog", backlog: "near-term" },
    ]);
    t.settings.update({ scheduler: { wavePromoteAt: 3 } });
    await t.round();
    expect(t.status("APP-2")).not.toBe("backlog");
    expect(t.status("APP-1")).toBe("backlog");
  });

  it("does not keep an eat alive for a Ready card a long-term card holds", async () => {
    const t = await parked([
      { id: "APP-1", dependsOn: ["APP-2"] },
      { id: "APP-2", ...longTerm },
    ]);
    await t.round();
    expect(t.heart.heldUntil("app", await t.heart.cards(t.project))).toBeNull();
    expect(t.heart.economy.eatState("app").state).not.toBe("eating");
  });

  it("does not hold other cards: a Ready card on the same files starts", async () => {
    const t = await parked([
      { id: "APP-1", dependsOn: ["APP-2"], writeScope: ["src/shared/**"] },
      { id: "APP-2", ...longTerm },
      { id: "APP-3", writeScope: ["src/shared/**"] },
    ]);
    t.settings.update({ scheduler: { sharedFileConcurrency: 1 } });
    await t.round();
    await until(() => t.fangs.length > 0);
    expect(t.fangs).toEqual(["APP-3"]);
    expect(t.status("APP-2")).toBe("backlog");
  });

  it("never starts a long-term card an operator or a bite hands to launch", async () => {
    const t = await parked([{ id: "APP-1", ...longTerm }]);
    const card = (await t.heart.cards(t.project)).find((c) => c.id === "APP-1");
    if (!card) throw new Error("APP-1 is missing");
    t.heart.launch(t.project, card);
    expect(t.heart.running.has("app/APP-1")).toBe(false);
    expect(t.status("APP-1")).toBe("backlog");
  });

  const promote = (card: string) => ({
    action: "promote_card" as const,
    card,
    fields: { writeScope: ["src/later/**"], acceptance: ["works"], tokenBudget: 1000, risk: "low" as const },
  });
  const toNearTerm = (card: string) => ({
    action: "update_card" as const,
    card,
    reason: "it is needed now",
    changes: { lane: "near-term" as const },
  });
  const stored = (t: Awaited<ReturnType<typeof parked>>, id: string) => {
    const c = t.backend.cards.get(`app/${id}`);
    return [c?.status, c?.backlog];
  };

  it("moves a long-term card to Ready when the user asks the head to promote it with promote_card", async () => {
    const { action: _, ...input } = promote("APP-1");
    const t = await parked(
      [{ id: "APP-1", ...longTerm, acceptance: ["works"] }],
      [{ tool: "boros_promote_card", input }],
    );
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "Promote APP-1 now, please.");
    expect(t.fake.inspections.map((i) => i.output)).toEqual(["Action promote_card (APP-1) done."]);
    expect(t.status("APP-1")).toBe("ready");
  });

  it("refuses the head's promote_card of a long-term card in a turn the user did not start", async () => {
    const { action: _, ...input } = promote("APP-1");
    const t = await parked(
      [{ id: "APP-1", ...longTerm, acceptance: ["works"] }],
      [{ tool: "boros_promote_card", input }],
    );
    const info = t.heart.sessions.get(t.heart.head("app").id);
    if (!info) throw new Error("the head is gone");
    await t.heart.headTurn(info, "A detector woke you.", "heart", { round: 0 });
    expect(t.fake.inspections.map((i) => i.output).join("\n")).toContain(
      "APP-1 is in the long-term backlog: boros promotes it only when the user asks",
    );
    expect(stored(t, "APP-1")).toEqual(["backlog", "long-term"]);
  });

  it("refuses to release a long-term card for an operator, an analysis proposal and the heart itself, by promote_card or a lane change", async () => {
    const t = await parked([
      { id: "APP-1", dependsOn: ["APP-2"] },
      { id: "APP-2", ...longTerm, acceptance: ["works"] },
    ]);
    const head = t.heart.head("app");
    for (const action of [promote("APP-2"), toNearTerm("APP-2")]) {
      // An acting operator's tool call (Heart.toolAction from a session whose turn the user did not start).
      expect(await t.heart.toolAction("app", head.id, action)).toContain("APP-2 is in the long-term backlog");
      // An analysis proposal applied by itself (asked false), and the heart's own action (no chat).
      await expect(t.heart.executeNow("app", action, head.id, new Map(), false)).rejects.toThrow(
        /APP-2 is in the long-term backlog: boros .* only when the user asks/,
      );
      await expect(t.heart.executeNow("app", action, undefined, new Map())).rejects.toThrow(
        /APP-2 is in the long-term backlog/,
      );
      expect(stored(t, "APP-2")).toEqual(["backlog", "long-term"]);
    }
    // Nothing was released, so the tick promotes nothing; parking a card is no release, and is allowed.
    await t.round();
    expect(stored(t, "APP-2")).toEqual(["backlog", "long-term"]);
    await t.heart.executeNow(
      "app",
      { ...toNearTerm("APP-2"), changes: { lane: "long-term" } },
      undefined,
      new Map(),
      false,
    );
    expect(stored(t, "APP-2")).toEqual(["backlog", "long-term"]);
  });

  it("promotes a dependency once the user asks the head to move it to the near-term lane", async () => {
    const { action: _, ...input } = toNearTerm("APP-2");
    const t = await parked(
      [
        { id: "APP-1", dependsOn: ["APP-2"] },
        { id: "APP-2", ...longTerm, acceptance: ["works"] },
      ],
      [{ tool: "boros_update_card", input }],
    );
    await t.round();
    expect(stored(t, "APP-2")).toEqual(["backlog", "long-term"]);
    await t.heart.chat(t.heart.head("app").id, "Move APP-2 to near-term.");
    expect(stored(t, "APP-2")).toEqual(["backlog", "near-term"]);
    await t.round();
    expect(t.status("APP-2")).not.toBe("backlog");
  });

  it("promotes a dependency once the user moves it to the near-term lane on the board", async () => {
    const t = await parked([
      { id: "APP-1", dependsOn: ["APP-2"] },
      { id: "APP-2", ...longTerm, acceptance: ["works"] },
    ]);
    await t.round();
    expect(stored(t, "APP-2")).toEqual(["backlog", "long-term"]);
    await t.heart.editCard("app", "APP-2", { lane: "near-term" });
    await t.round();
    expect(t.status("APP-2")).not.toBe("backlog");
  });

  it("does not promote a card the user parked long-term after the promotions were planned", async () => {
    const t = await parked([
      { id: "APP-1", dependsOn: ["APP-2", "APP-3"] },
      { id: "APP-2", status: "backlog", backlog: "near-term" },
      { id: "APP-3", status: "backlog", backlog: "near-term", dependsOn: ["APP-4"] },
      { id: "APP-4", status: "backlog", backlog: "near-term" },
    ]);
    // While the first promotion is written, the user parks the next candidate.
    const run = t.heart.executeNow.bind(t.heart);
    let parkedOnce = false;
    t.heart.executeNow = async (...args: Parameters<typeof run>) => {
      await run(...args);
      if (parkedOnce) return;
      parkedOnce = true;
      await t.heart.editCard("app", "APP-3", { lane: "long-term" });
    };
    await t.round();
    expect(t.status("APP-2")).not.toBe("backlog");
    expect(stored(t, "APP-3")).toEqual(["backlog", "long-term"]);
    // Nor the near-term card behind it: no Ready card reaches it any more without passing the long-term one.
    expect(stored(t, "APP-4")).toEqual(["backlog", "near-term"]);
  });

  it("does not start a Ready pick the user sent back to the long-term backlog since it was picked", async () => {
    const t = await parked([{ id: "APP-1" }]);
    const pick = (await t.heart.cards(t.project)).find((c) => c.id === "APP-1");
    if (!pick) throw new Error("APP-1 is missing");
    await t.backend.updateCard(t.project, { ...pick, status: "backlog", backlog: "long-term" });
    await t.heart.cards(t.project);
    t.heart.launch(t.project, pick);
    expect(t.heart.running.has("app/APP-1")).toBe(false);
  });

  it("answers a bite of a Ready card a long-term card holds with that card, its lane and the user's release", async () => {
    const t = await parked([
      { id: "APP-1", dependsOn: ["APP-2"] },
      { id: "APP-2", status: "backlog", backlog: "near-term", dependsOn: ["APP-3"] },
      { id: "APP-3", ...longTerm },
    ]);
    await t.heart.cards(t.project);
    const answer = await t.heart.command("app", "bite", "APP-1");
    expect(answer).toContain("APP-1 waits for APP-3, a long-term backlog card");
    expect(answer).toContain("Promote APP-3 with promote_card or move it to the near-term lane");
    expect(answer).not.toContain("Bite those first");
    const [queued] = t.heart.biteQueue.list("app");
    expect(queued?.card).toBe("APP-1");
    expect(queued?.reason).toContain("APP-1 waits for APP-3, a long-term backlog card");
    expect(queued?.startsWhen).toBe(
      "once you promote APP-3 (promote_card) or move it to the near-term lane, and it is done",
    );
    // A plain dependency wait reads as before.
    const u = await parked([
      { id: "APP-1", dependsOn: ["APP-2"] },
      { id: "APP-2", status: "blocked" },
    ]);
    await u.heart.cards(u.project);
    expect(await u.heart.command("app", "bite", "APP-1")).toContain("Bite those first");
  });

  it("keeps a Ready card a long-term card holds out of a breaker's half-open candidates and of the wave count", async () => {
    const t = await parked([
      { id: "APP-1", version: "v0.3", dependsOn: ["APP-2"] },
      { id: "APP-2", version: "v0.3", ...longTerm },
      { id: "APP-3", version: "v0.3" },
      { id: "APP-4", version: "v0.4", status: "backlog", backlog: "near-term" },
    ]);
    await t.heart.cards(t.project);
    expect(t.heart.readyCached("app").map((c) => c.id)).toEqual(["APP-3"]);
    // APP-3 done, only the held APP-1 is left in v0.3: the next wave is promoted all the same.
    const third = t.backend.cards.get("app/APP-3");
    if (!third) throw new Error("APP-3 is missing");
    await t.backend.setStatus(t.project, third, "done");
    t.settings.update({ scheduler: { wavePromoteAt: 1 } });
    await t.round();
    expect(t.status("APP-4")).not.toBe("backlog");
    expect(t.status("APP-1")).toBe("ready");
    expect(t.fangs).not.toContain("APP-1");
  });
});
