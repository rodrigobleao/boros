import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setup, stopHeart } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import type { CardRunner } from "../pipeline/runner";
import type { SessionManager } from "../sessions/manager";
import { StatusBoard, transcriptFile } from "./board";

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  title: id,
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
  writeScope: [`src/${id}/**`],
  tokenBudget: 1000,
  acceptance: ["works"],
  createdAt: "2026-12-01T00:00:00Z",
  ...extra,
});

const repo = (name: string) => ({ name, path: `/r/${name}`, github: `acme/${name}` });
const project: Project = { slug: "app", name: "App", repos: [repo("web")] };
const twoRepos: Project = { ...project, repos: [repo("web"), repo("api")] };

function board(cards: Card[], extra: Partial<ConstructorParameters<typeof StatusBoard>[0]> = {}) {
  const root = tempDir("board");
  const db = new Db(":memory:");
  for (const c of cards)
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      c.project,
      c.id,
      c.status,
      c.risk,
      JSON.stringify(c),
      c.createdAt,
    );
  return new StatusBoard({
    db,
    sessions: { messages: () => [], tokens: () => 0 } as unknown as SessionManager,
    runner: { fangOf: () => null, question: () => null } as unknown as CardRunner,
    statusDir: join(root, "status"),
    worktreesDir: join(root, "worktrees"),
    now: () => new Date("2026-12-09T00:00:00Z"),
    ...extra,
  });
}

function cardsFile(cards: Card[]): Promise<string> {
  const b = board(cards);
  return b.write(project).then(() => readFileSync(join(b.dir("app"), "cards.md"), "utf8"));
}

describe("critical priority in the status file", () => {
  it("is shown the same way for every card type, in and out of the backlog", async () => {
    const file = await cardsFile([
      card("APP-1", { priorityCritical: true }),
      card("APP-2", { type: "fix", priorityCritical: true, status: "in_progress" }),
      card("APP-3", { type: "chore", status: "backlog", backlog: "near-term", priorityCritical: true }),
    ]);
    expect(file).toContain("## APP-1 APP-1\n- status: ready · priority: critical");
    expect(file).toContain("## APP-2 APP-2\n- status: in_progress · priority: critical");
    expect(file).toContain("## APP-3 APP-3\n- status: backlog · lane: near-term · priority: critical");
  });

  it("is not shown for a card that is not critical", async () => {
    const file = await cardsFile([card("APP-1", { type: "fix" })]);
    expect(file).toContain("- status: ready\n");
    expect(file).not.toContain("priority: critical");
  });
});

describe("card references in the status files (boros#848)", () => {
  const cards = [
    card("web#1", { status: "done" }),
    card("web#2"),
    card("web#3", { title: "Login", dependsOn: ["web#2"], status: "blocked" }),
  ];
  const chats = () => [{ id: "s1", kind: "card" as const, cardId: "web#3", title: "web#3 · Login" }];

  async function files(p: Project) {
    const b = board(cards, { chats });
    await b.write(p);
    const read = (f: string) => readFileSync(join(b.dir("app"), f), "utf8");
    return { cards: read("cards.md"), chats: read("chats.md"), summary: b.summary("app", p === project) };
  }

  it("shows cards as #number in a single-repo project", async () => {
    const f = await files(project);
    expect(f.cards).toContain("## #3 Login");
    expect(f.cards).toContain("depends on: #2");
    expect(f.cards).toContain("Ids of done and cancelled cards (never reuse them): #1");
    expect(f.cards).not.toContain("## web#");
    expect(f.chats).toContain("- #3 · Login (card chat s1) — shaping card #3");
    expect(f.summary).toBe("- #3 (blocked): no reason recorded");
  });

  it("shows cards as repo#number in a project of several repositories", async () => {
    const f = await files(twoRepos);
    expect(f.cards).toContain("## web#3 Login");
    expect(f.cards).toContain("depends on: web#2");
    expect(f.cards).toContain("Ids of done and cancelled cards (never reuse them): web#1");
    expect(f.chats).toContain("- web#3 · Login (card chat s1) — shaping card web#3");
    expect(f.summary).toBe("- web#3 (blocked): no reason recorded");
  });

  it("names a running card's transcript file with a filesystem-safe form of its reference", async () => {
    const b = board([card("web#5", { status: "in_progress" })], {
      runner: { fangOf: () => "f1", question: () => null } as unknown as CardRunner,
      sessions: {
        tokens: () => 0,
        lastMessageMark: () => null,
        recentMessages: () => [],
      } as unknown as SessionManager,
    });
    await b.write(project);
    expect(transcriptFile("web#5")).toBe("web-5.transcript.md");
    const transcript = readFileSync(join(b.dir("app"), "web-5.transcript.md"), "utf8");
    expect(transcript).toMatch(/^# #5 transcript/);
    expect(readFileSync(join(b.dir("app"), "cards.md"), "utf8")).toContain(
      "- transcript: web-5.transcript.md",
    );
  });
});

describe("a stopped status board", () => {
  it("writes nothing for a refresh scheduled after it stopped", async () => {
    const b = board([card("APP-1")]);
    b.stop();
    b.schedule(project, 0);
    await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(b.dir("app"))).toBe(false);
  });

  it("writes nothing when asked to write after it stopped", async () => {
    const b = board([card("APP-1")]);
    b.stop();
    await b.write(project);
    expect(existsSync(b.dir("app"))).toBe(false);
  });
});

describe("what a fang's messages say about its card", () => {
  afterEach(stopHeart);

  function fang() {
    const t = setup({ respond: () => "ok" });
    t.db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      "app",
      "WEB-1",
      "blocked",
      "low",
      JSON.stringify(card("WEB-1", { status: "blocked" })),
      "2026-12-01T00:00:00Z",
    );
    t.db.run(
      "INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at) VALUES ('f1', 'app', 'fang', 'ended', 'f', 'WEB-1', 'fake', 'standard', 'fang', '2026-12-01T00:00:00Z')",
    );
    let n = 0;
    const say = (role: string, text: string) => {
      n++;
      t.db.run(
        "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, 'f1', ?, ?, ?)",
        `m${n}`,
        role,
        text,
        `2026-12-01T00:00:${String(n).padStart(2, "0")}Z`,
      );
    };
    const report = (summary: string) =>
      say("assistant", `\`\`\`boros-report\n{"status":"blocked","summary":"${summary}"}\n\`\`\``);
    const details = () => t.heart.cardDetails("app", "WEB-1");
    return { say, report, details, heart: t.heart };
  }

  it("shows the last error and report, and newer ones as they arrive", async () => {
    const f = fang();
    f.say("system", "error: first");
    f.report("first try");
    expect(await f.details()).toMatchObject({ error: "error: first", report: "blocked: first try" });
    f.say("tool", "Read file");
    f.say("system", "Stopped: second");
    expect(await f.details()).toMatchObject({ error: "Stopped: second", report: "blocked: first try" });
    f.report("second try");
    expect(await f.details()).toMatchObject({ error: "Stopped: second", report: "blocked: second try" });
  });

  it("keeps the last transcript entries, oldest first", async () => {
    const f = fang();
    for (let i = 1; i <= 60; i++) f.say("assistant", `line ${i}`);
    expect(f.heart.sessions.recentMessages("f1", 3).map((m) => m.text)).toEqual([
      "line 58",
      "line 59",
      "line 60",
    ]);
  });
});

describe("scheduled refreshes", () => {
  it("never run two at once, and run once more when asked meanwhile", async () => {
    vi.useFakeTimers();
    try {
      const b = board([]);
      let running = 0;
      let most = 0;
      const done: Array<() => void> = [];
      const write = vi.spyOn(b, "write").mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            most = Math.max(most, ++running);
            done.push(() => {
              running--;
              resolve();
            });
          }),
      );
      b.schedule(project, 10);
      await vi.advanceTimersByTimeAsync(10);
      b.schedule(project, 10);
      await vi.advanceTimersByTimeAsync(10);
      expect(write).toHaveBeenCalledTimes(1);
      done[0]?.();
      await vi.advanceTimersByTimeAsync(10);
      expect(write).toHaveBeenCalledTimes(2);
      expect(most).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
