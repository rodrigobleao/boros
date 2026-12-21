import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  chatSays,
  newCard,
  replaceHeart,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Heart } from "../heart";
import { memoryStore } from "../memory/actions";
import { cwdFolderName } from "../pipeline/runner";

afterEach(stopHeart);

describe("several head chats per project (ADR 0027)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const create = (id: string, title?: string) =>
    block({ action: "create_cards", cards: [newCard(id, title ? { title } : {})] });

  /** A head that does what the message ends with: "make APP-n [titled …]" creates that card, "release" releases. */
  function heads() {
    const instructions: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        instructions.push(opts.instructions);
        const make = /make (APP-\d+)(?: titled (.+))?$/.exec(text);
        if (make) return create(make[1] as string, make[2]);
        if (text.endsWith("release")) return block({ action: "release", version: "v1.0.0", notes: "n" });
        return "ok";
      },
    });
    const backlogCard = (id: string) =>
      env.backend.cards.set(
        `app/${id}`,
        Card.parse({
          ...newCard(id),
          project: "app",
          status: "backlog",
          backlog: "near-term",
          writeScope: [],
          acceptance: [],
          createdAt: "2026-01-01T00:00:00Z",
        }),
      );
    return { ...env, instructions, backlogCard };
  }

  it("keeps several open chats, each with its own history, mode and model", async () => {
    const t = heads();
    const boros = t.heart.head("app");
    const a = t.heart.createChat("app");
    const b = t.heart.createChat("app");
    await t.heart.chat(a.id, "about login");
    t.heart.setChatMode(b.id, "autonomous");
    t.heart.switchModel(a.id, "fake", "standard");

    const open = t.heart.sessions.chats.open("app").map((c) => c.sessionId);
    expect(open).toEqual([boros.id, a.id, b.id]);
    expect(t.heart.sessions.messages(b.id).some((m) => m.text === "about login")).toBe(false);
    expect(t.heart.sessions.get(a.id)?.tier).toBe("standard");
    expect(t.heart.sessions.get(b.id)?.tier).toBe("reasoning");
    expect(t.heart.sessions.get(b.id)?.chatMode).toBe("autonomous");
    expect(t.heart.sessions.get(boros.id)?.chatMode).toBe("manual");
    expect(t.heart.head(null).id).toBe(t.heart.head(null).id);
  });

  it("creates both cards when two chats race for one id, each hearing only its own result", async () => {
    const t = heads();
    const a = t.heart.createChat("app");
    const b = t.heart.createChat("app");
    // Two different cards: two reports of the same one would join (HEART-109).
    await Promise.all([
      t.heart.chat(a.id, "make APP-1 titled Login page"),
      t.heart.chat(b.id, "make APP-1 titled Export the board"),
    ]);

    const first = [a, b].filter((c) => chatSays(t.heart, c.id, "Created 1 card(s): APP-1 (#1)"));
    const second = [a, b].filter((c) => chatSays(t.heart, c.id, "Created 1 card(s): APP-2 (you sent APP-1"));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.id).not.toBe(second[0]?.id);
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("ready");
    expect(chatSays(t.heart, t.heart.head("app").id, "APP-1")).toBe(false);
  });

  it("shows a pending confirmation and its outcome in the chat whose head sent it", async () => {
    const t = heads();
    const a = t.heart.createChat("app");
    const b = t.heart.createChat("app");
    const shown: Array<{ sessionId: string; text: string }> = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message") shown.push({ sessionId: m.message.sessionId, text: m.message.text });
    });
    await t.heart.chat(a.id, "release");
    const [pending] = t.heart.listPendingActions();
    expect(pending?.sessionId).toBe(a.id);
    const waiting = shown.filter((m) => m.text.includes("needs your confirmation"));
    expect(waiting.map((m) => m.sessionId)).toEqual([a.id]);

    t.heart.rejectAction(pending?.id ?? "");
    expect(chatSays(t.heart, a.id, "The user rejected")).toBe(true);
    expect(chatSays(t.heart, b.id, "The user rejected")).toBe(false);
  });

  it("tells project-wide events to the current Boros Head, which a new one replaces", async () => {
    const t = heads();
    t.backlogCard("APP-2");
    const first = t.heart.head("app");
    const free = t.heart.createChat("app");
    /** What a chat's head hears from the heart with its next turn. */
    const hears = (id: string) => (t.heart.headNotes.get(id) ?? []).join("\n");
    await t.heart.editCard("app", "APP-2", { title: "Renamed" });
    expect(hears(first.id)).toContain("The user edited APP-2");
    expect(hears(free.id)).not.toContain("The user edited APP-2");
    // The user's own edit is told to the head, never echoed in a chat (boros#1600).
    expect(chatSays(t.heart, first.id, "The user edited APP-2")).toBe(false);
    expect(chatSays(t.heart, free.id, "The user edited APP-2")).toBe(false);

    const second = t.heart.newBorosHead("app");
    expect(second.id).not.toBe(first.id);
    expect(t.heart.sessions.get(first.id)?.chat?.archivedAt).not.toBeNull();
    expect(t.heart.sessions.chats.open("app").map((c) => c.sessionId)).not.toContain(first.id);
    await t.heart.editCard("app", "APP-2", { title: "Again" });
    expect(hears(second.id)).toContain("The user edited APP-2");
    // A notice that is posted goes to the new Boros Head's chat too.
    t.heart.noteForHead("app", "Main of web is green again.");
    expect(chatSays(t.heart, second.id, "Main of web is green again.")).toBe(true);
    expect(chatSays(t.heart, free.id, "Main of web is green again.")).toBe(false);
    expect(t.heart.head("app").id).toBe(second.id);
  });

  it("reseeds a chat's head from its own messages after a restart", async () => {
    const t = heads();
    const a = t.heart.createChat("app");
    const b = t.heart.createChat("app");
    await t.heart.chat(a.id, "remember pineapple");
    await t.heart.chat(b.id, "remember mango");
    // A restart leaves the history and no running head.
    t.heart.sessions.end(a.id);
    t.heart.sessions.end(b.id);
    t.instructions.length = 0;

    await t.heart.chat(a.id, "what did I say?");
    const seed = t.instructions.at(-1) ?? "";
    expect(seed).toContain("remember pineapple");
    expect(seed).not.toContain("mango");
    expect(t.heart.sessions.isLive(a.id)).toBe(true);
    expect(t.heart.sessions.isLive(b.id)).toBe(false);
    expect(t.heart.sessions.get(a.id)?.state).not.toBe("ended");
  });

  it("applies a preference saved in one chat in a new head chat after a heart restart", async () => {
    const block = (a: unknown) => `\`\`\`boros-action\n${JSON.stringify(a)}\n\`\`\``;
    const instructions: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        instructions.push(opts.instructions);
        return text.startsWith("save")
          ? block({
              action: "remember",
              name: "terse",
              description: "Keep answers short",
              type: "preference",
              body: "Answer in one line.",
            })
          : "ok";
      },
    });
    const first = t.heart.createChat("app");
    await t.heart.chat(first.id, "save it");
    t.heart.stop();
    const next = new Heart(t.heart.d);
    replaceHeart(next);
    await next.recover();
    instructions.length = 0;
    const fresh = next.createChat("app");
    await next.chat(fresh.id, "hello");
    expect(instructions.at(-1)).toContain("Answer in one line.");
  });

  it("gives the judge the global and the project memory items", async () => {
    const t = setup({ respond: () => "ok" });
    const store = memoryStore(t.heart);
    store.write("global", { name: "g-item", description: "d", type: "preference", body: "global text" });
    store.write({ project: "app" }, { name: "p-item", description: "d", type: "rule", body: "project text" });
    await t.heart.judge.judge({
      project: t.heart.projects.get("app"),
      card: null,
      risk: null,
      questions: [{ id: "q1", text: "Which folder?", options: ["a", "b"] }],
    });
    const judge = t.fake.sessions.find((s) => s.instructions.includes("You are the boros judge"));
    expect(judge?.instructions).toContain("global text");
    expect(judge?.instructions).toContain("project text");
  });

  it("opens a card's chat titled with the card, and the same chat again", async () => {
    const t = heads();
    t.backlogCard("APP-1");
    const first = await t.heart.openCardChat("app", "APP-1", "lick APP-1: Card APP-1");
    expect(first.created).toBe(true);
    expect(first.session.title).toBe("APP-1 · Card APP-1");
    expect(first.session.chat).toMatchObject({ kind: "card", cardId: "APP-1" });
    await until(() => chatSays(t.heart, first.session.id, "lick APP-1"));

    const before = t.heart.sessions.list("app").length;
    const again = await t.heart.openCardChat("app", "APP-1", "lick APP-1: Card APP-1");
    expect(again.created).toBe(false);
    expect(again.session.id).toBe(first.session.id);
    expect(t.heart.sessions.list("app")).toHaveLength(before);
  });

  it("takes a card's chat out of the sidebar when the card is done, and keeps it readable", async () => {
    const t = heads();
    t.backlogCard("APP-1");
    const { session } = await t.heart.openCardChat("app", "APP-1", "lick APP-1");
    await until(() => chatSays(t.heart, session.id, "lick APP-1"));
    const card = t.backend.cards.get("app/APP-1") as Card;
    t.backend.cards.set("app/APP-1", { ...card, status: "done" });
    await t.heart.cards(t.heart.projects.get("app"));

    expect(t.heart.sessions.chats.open("app").map((c) => c.sessionId)).not.toContain(session.id);
    expect(t.heart.sessions.get(session.id)?.chat?.archivedAt).not.toBeNull();
    expect(chatSays(t.heart, session.id, "lick APP-1")).toBe(true);
    await expect(t.heart.chat(session.id, "more")).rejects.toThrow("archived");
  });

  it("titles a new chat from its first message and never renames it after the user did", async () => {
    const t = heads();
    const chat = t.heart.createChat("app");
    expect(chat.title).toBe("New chat");
    await t.heart.chat(chat.id, "Plan the billing   rewrite");
    expect(t.heart.sessions.get(chat.id)?.title).toBe("Plan the billing rewrite");

    const other = t.heart.createChat("app");
    t.heart.renameChat(other.id, "Mine");
    await t.heart.chat(other.id, "first words");
    await t.heart.chat(other.id, "more words");
    expect(t.heart.sessions.get(other.id)?.title).toBe("Mine");

    const untouched = t.heart.createChat("app");
    await t.heart.chat(untouched.id, "one");
    await t.heart.chat(untouched.id, "two");
    expect(t.heart.sessions.get(untouched.id)?.title).toBe("one");
  });

  it("refuses a model switch on an archived chat and keeps the current Boros Head", async () => {
    const t = heads();
    const first = t.heart.head("app");
    const second = t.heart.newBorosHead("app");
    expect(() => t.heart.switchModel(first.id, "fake", "standard")).toThrow("archived");
    expect(t.heart.sessions.isLive(first.id)).toBe(false);
    expect(t.heart.head("app").id).toBe(second.id);
    const chat = t.heart.createChat("app");
    t.heart.archiveChat(chat.id);
    expect(() => t.heart.switchModel(chat.id, "fake", "standard")).toThrow("archived");
  });

  it("archives a chat only when asked, and it stays readable", async () => {
    const t = heads();
    const chat = t.heart.createChat("app");
    await t.heart.chat(chat.id, "hello");
    t.heart.archiveChat(chat.id);
    expect(t.heart.sessions.chats.open("app").map((c) => c.sessionId)).not.toContain(chat.id);
    expect(chatSays(t.heart, chat.id, "hello")).toBe(true);
  });

  it("lists each open chat with the card or subject it shapes in the project's status files", async () => {
    const t = heads();
    t.backlogCard("APP-1");
    await t.heart.openCardChat("app", "APP-1");
    const free = t.heart.createChat("app", "Pricing ideas");
    await t.heart.status.write(t.heart.projects.get("app"));
    const file = readFileSync(join(t.heart.status.dir("app"), "chats.md"), "utf8");
    expect(file).toContain("APP-1 · Card APP-1");
    expect(file).toContain("shaping card APP-1");
    expect(file).toContain(`Pricing ideas (free chat ${free.id}) — shaping subject: Pricing ideas`);
  });

  it("titles a card's chat and lists it in chats.md as #number in a single-repo project (boros#848)", async () => {
    const t = heads();
    t.backlogCard("web#7");
    const { session } = await t.heart.openCardChat("app", "web#7");
    expect(session.title).toBe("#7 · Card web#7");
    await t.heart.status.write(t.heart.projects.get("app"));
    const file = readFileSync(join(t.heart.status.dir("app"), "chats.md"), "utf8");
    expect(file).toContain(`#7 · Card #7 (card chat ${session.id}) — shaping card #7`);
  });

  it("links a card's chat and review in its details", async () => {
    const t = heads();
    t.backlogCard("APP-1");
    const { session } = await t.heart.openCardChat("app", "APP-1");
    const details = await t.heart.status.details("app", "APP-1");
    expect(details?.chat).toBe(session.id);
    expect(details?.review).toBeNull();
  });
});

describe("the machine (principles 7 and 9)", () => {
  const done = (opts: { level: string }) => (opts.level === "investigator" ? approve : report("done"));
  const stored = (id: string) =>
    Card.parse({ ...newCard(id), project: "app", status: "ready", createdAt: "2026-12-06T00:00:00Z" });

  function withBoros(env: ReturnType<typeof setup>) {
    env.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: env.paths.repo, github: "me/boros" }],
    });
  }

  function diskFull(): Error {
    const e = Object.assign(
      new Error("ENOSPC: no space left on device, open '/Users/x/.boros/transcripts/02d.jsonl'"),
      { code: "ENOSPC" },
    );
    e.stack = `Error: ENOSPC\n    at writeFileSync (node:fs:1:1)\n    at Transcripts.append (${join(import.meta.dirname, "../transcripts/store.ts")}:10:5)`;
    return e;
  }

  it("files no FIX card for an environment error and warns once per code per hour", async () => {
    const env = setup({ respond: done });
    withBoros(env);
    await env.heart.reportProblem(diskFull(), "UI-26");
    await env.heart.reportProblem(diskFull(), "UI-26");
    await env.heart.reportProblem(
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      "chat",
    );
    expect([...env.backend.cards.values()].filter((c) => c.id.startsWith("FIX-"))).toEqual([]);
    const events = env.heart.notifier.list().map((n) => n.event);
    expect(events.filter((e) => e === "machine.problem")).toHaveLength(2);
    expect(events).not.toContain("heart.problem");
  });

  it("warns again about the same environment error after an hour", async () => {
    let now = new Date("2026-12-06T10:00:00Z");
    const env = setup({ respond: done }, undefined, { now: () => now });
    await env.heart.reportProblem(diskFull(), "UI-26");
    now = new Date("2026-12-06T10:59:00Z");
    await env.heart.reportProblem(diskFull(), "UI-26");
    now = new Date("2026-12-06T11:01:00Z");
    await env.heart.reportProblem(diskFull(), "UI-26");
    const sent = env.heart.notifier.list().filter((n) => n.event === "machine.problem");
    expect(sent).toHaveLength(2);
  });

  it("starts no card while the disk is low, and says why in the status and the digest", async () => {
    const env = setup({ respond: done }, undefined, { freeDiskGb: 2 });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1"));
    expect(await env.heart.command("app", "eat")).toContain("disk 2.0 GB free, under 5 GB");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("ready");
    expect(await env.heart.command("app", "rattle")).toContain(
      "Machine: no new card starts while the disk 2.0 GB free, under 5 GB",
    );
    await env.heart.status.write(project);
    expect(readFileSync(join(env.heart.status.dir("app"), "cards.md"), "utf8")).toContain("disk 2.0 GB free");
    const digest = await env.heart.digest.view("app");
    expect(digest.idle).toContain("APP-1: no new card starts while the disk 2.0 GB free, under 5 GB");
    expect(env.heart.notifier.list().map((n) => n.event)).toContain("disk.low");
  });

  it("removes the temporary folder a card's sessions got from the runtime when the card ends", async () => {
    const agentTemp = tempDir("agent-temp");
    const env = setup({ respond: done, writes: { "src/a.ts": "a\n" } }, undefined, {
      agentTempDirs: [agentTemp],
    });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1"));
    const mine = join(agentTemp, cwdFolderName(join(env.paths.worktrees, "app", "APP-1")));
    const other = join(agentTemp, cwdFolderName(join(env.paths.worktrees, "app", "APP-10")));
    mkdirSync(join(mine, "session", "tasks"), { recursive: true });
    mkdirSync(other, { recursive: true });
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(existsSync(mine)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it("gives a card's fang its own TMPDIR under the state folder and removes it when the session ends", async () => {
    const env = setup({ respond: done, writes: { "src/a.ts": "a\n" } });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1"));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    const fang = env.fake.sessions.find((s) => s.level === "executor");
    const tmp = fang?.sandbox.env.TMPDIR ?? "";
    expect(tmp.startsWith(realpathSync(join(env.paths.home, "tmp")))).toBe(true);
    expect(fang?.sandbox.writable).toContain(tmp);
    expect(existsSync(tmp)).toBe(false);
  });

  it("removes a done card's leftover worktree when the janitor sweeps, and keeps a blocked card's", async () => {
    const env = setup({ respond: done, writes: { "src/a.ts": "a\n" } });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(project, stored("APP-1"));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    const leftover = join(env.paths.worktrees, "app", "APP-1");
    mkdirSync(join(leftover, "node_modules"), { recursive: true });
    await env.backend.createCard(project, Card.parse({ ...stored("APP-2"), status: "blocked" }));
    await env.heart.command("app", "rattle");
    const blocked = join(env.paths.worktrees, "app", "APP-2");
    mkdirSync(blocked, { recursive: true });
    await env.heart.sweepDisk();
    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(blocked)).toBe(true);
  });

  it("removes the temp folders a previous process's sessions left when the janitor sweeps", async () => {
    const env = setup({ respond: done });
    const left = join(env.paths.home, "tmp", "crashed-session");
    mkdirSync(join(left, "pnpm-store"), { recursive: true });
    await env.heart.sweepDisk();
    expect(existsSync(left)).toBe(false);
  });

  it("shows boros's disk footprint by category and the free space in the status and the digest", async () => {
    const env = setup({ respond: done });
    await env.heart.sweepDisk();
    const line =
      /Disk: boros uses .* of its 10 GB budget \(worktrees .*, stores .*, temp .*, transcripts .*, logs .*\); 100\.0 GB free on the machine\./;
    expect(await env.heart.command("app", "rattle")).toMatch(line);
    expect(await env.heart.command(null, "rattle")).toMatch(line);
    const digest = await env.heart.digest.view("app");
    expect(digest.quota.some((q) => line.test(q))).toBe(true);
  });

  it("sends one disk.cleaned notification when the janitor deletes the oldest items over the budget", async () => {
    const env = setup({ respond: done });
    env.settings.update({ disk: { budgetGb: 1 / 1024 ** 2, logMaxMb: 50 } });
    mkdirSync(env.paths.transcripts, { recursive: true });
    writeFileSync(join(env.paths.transcripts, "old.jsonl"), "x".repeat(64 * 1024));
    await env.heart.sweepDisk();
    const sent = env.heart.notifier.list().filter((n) => n.event === "disk.cleaned");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toContain("old.jsonl");
    expect(existsSync(join(env.paths.transcripts, "old.jsonl"))).toBe(false);
  });

  it("pushes a low disk as its own time-sensitive event", async () => {
    const env = setup({ respond: done }, undefined, { freeDiskGb: 2 });
    await env.heart.command("app", "eat");
    await env.heart.idle();
    const sent = env.heart.notifier.list().filter((n) => n.event === "disk.low");
    expect(sent.map((n) => [n.level, n.pushed])).toEqual([["time_sensitive", 1]]);
  });

  it("keeps other machine problems active, not time sensitive", async () => {
    const env = setup({ respond: done });
    await env.heart.reportProblem(
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      "github",
    );
    const sent = env.heart.notifier.list().filter((n) => n.event === "machine.problem");
    expect(sent.map((n) => n.level)).toEqual(["active"]);
  });
});
