import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

describe("head operator actions, part 1 (ADR 0043, HEART-77)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

  /**
   * A project whose Boros Head answers "do it" with the action `say` set. Card chats (lick all interviews) reply and
   * wait; fangs finish at once.
   */
  function operatorSetup() {
    let headAction: unknown = null;
    /** While set, fangs hang until interrupted: a running card keeps the eat alive. */
    const hold = { fangs: false };
    const env = setup({
      hang: (opts) => hold.fangs && opts.level !== "planner" && opts.level !== "investigator",
      respond: (opts, text) => {
        if (opts.level === "planner") {
          if (text.endsWith("do it") && headAction) return `On it.\n${block(headAction)}`;
          return "Let us talk about it.";
        }
        if (opts.level === "investigator")
          return '```boros-verdict\n{"verdict":"approve","findings":[]}\n```';
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    const head = env.heart.head("app");
    /** The Boros Head sends `action`; it runs at once, before the chat turn ends. */
    const say = async (action: unknown) => {
      headAction = action;
      await env.heart.chat(head.id, "do it");
      headAction = null;
    };
    const add = (n: number, status: Card["status"], extra: Partial<Card> = {}) => {
      const id = `APP-${n}`;
      env.backend.cards.set(
        `app/${id}`,
        Card.parse({
          ...newCard(id),
          project: "app",
          status,
          ...(status === "backlog"
            ? { backlog: "near-term", writeScope: [], acceptance: [], description: "Later." }
            : {}),
          createdAt: `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`,
          ...extra,
        }),
      );
    };
    const eat = () => env.heart.economy.eatState("app");
    const entries = () => env.heart.undoLog.list("app");
    const last = () => entries().at(-1);
    const view = () => env.heart.interviews.view("app");
    const states = () => view()?.entries.map((e) => `${e.card}:${e.state}`) ?? [];
    const settle = async () => {
      await env.heart.interviews.idle();
      await new Promise((r) => setTimeout(r, 20));
      await env.heart.interviews.idle();
    };
    const saidInChat = (text: string) => chatSays(env.heart, head.id, text);
    /** A Ready card whose fang hangs: an eat that starts it keeps eating. */
    const busy = () => {
      hold.fangs = true;
      add(9, "ready", { writeScope: ["busy/**"] });
    };
    return { ...env, head, say, add, busy, eat, entries, last, view, states, settle, saidInChat };
  }

  describe("eat, bite, bask and resume_quota", () => {
    it("eats the project like boros eat, audits it with its reason, and its undo basks", async () => {
      const t = operatorSetup();
      t.busy();
      await t.say({ action: "eat", reason: "ready cards are waiting" });
      expect(t.eat().state).toBe("eating");
      const entry = t.last();
      expect(entry).toMatchObject({ action: "eat", card: "app", undoable: true });
      expect(entry?.summary).toContain("ready cards are waiting");
      const digest = await t.heart.digestOf("app");
      expect(digest.items.find((i) => i.ref === entry?.id)?.verbs).toContain("undo");

      const undone = await t.heart.undo(entry?.id ?? "");
      expect(t.eat()).toEqual({ state: "paused", reason: "bask" });
      expect(undone.undoNote).toContain("Paused");
    });

    it("basks the project like boros bask, audits it, and its undo eats again", async () => {
      const t = operatorSetup();
      t.busy();
      await t.say({ action: "eat", reason: "go" });
      await t.say({ action: "bask", reason: "the provider is flaky" });
      expect(t.eat()).toEqual({ state: "paused", reason: "bask" });
      const entry = t.last();
      expect(entry).toMatchObject({ action: "bask", card: "app", undoable: true });
      expect(entry?.summary).toContain("the provider is flaky");

      await t.heart.undo(entry?.id ?? "");
      expect(t.eat().state).toBe("eating");
    });

    it("bites the named Ready card like boros bite and lists it in the digest without undo", async () => {
      const t = operatorSetup();
      t.add(1, "ready");
      t.add(2, "ready");
      await t.say({ action: "bite", card: "APP-2", reason: "it unblocks the release" });
      await until(() => t.backend.cards.get("app/APP-2")?.status === "done");
      expect(t.backend.cards.get("app/APP-2")?.status).toBe("done");
      expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
      const entry = t.last();
      expect(entry).toMatchObject({ action: "bite", card: "APP-2", undoable: false });
      expect(entry?.summary).toContain("it unblocks the release");
      const digest = await t.heart.digestOf("app");
      const item = digest.items.find((i) => i.ref === entry?.id);
      expect(item?.kind).toBe("action");
      expect(item?.verbs).not.toContain("undo");
    });

    it("resumes the quota pauses like boros resume and lists it without undo", async () => {
      const t = operatorSetup();
      t.busy();
      t.heart.economy.setEat("app", "paused", "usage");
      await t.say({ action: "resume_quota", reason: "the window reset" });
      expect(t.eat().state).toBe("eating");
      expect(t.last()).toMatchObject({ action: "resume_quota", card: "app", undoable: false });
    });
  });

  describe("refusals: nothing changes and the chat hears why", () => {
    it("refuses an action on an unknown project", async () => {
      const t = operatorSetup();
      const result = await t.heart.operate(null, { action: "eat", project: "nope", reason: "why not" });
      expect(result).toEqual({ ok: false, refused: "nope is not a project of boros" });
      expect(t.entries()).toEqual([]);
    });

    it("refuses another project from a project's chat", async () => {
      const t = operatorSetup();
      await t.say({ action: "eat", project: "other", reason: "why not" });
      expect(t.saidInChat("a chat of app cannot operate other")).toBe(true);
      expect(t.eat().state).toBe("idle");
      expect(t.entries()).toEqual([]);
    });

    it("refuses a bite of an unknown card", async () => {
      const t = operatorSetup();
      t.add(1, "ready");
      await t.say({ action: "bite", card: "APP-9", reason: "go" });
      expect(t.saidInChat("bite refused: APP-9 is not a card of app")).toBe(true);
      expect(t.backend.cards.get("app/APP-1")?.status).toBe("ready");
      expect(t.entries()).toEqual([]);
    });

    it("refuses a bite of a card that is not Ready", async () => {
      const t = operatorSetup();
      t.add(1, "blocked");
      await t.say({ action: "bite", card: "APP-1", reason: "go" });
      expect(t.saidInChat("bite refused: APP-1 is blocked, not ready")).toBe(true);
      expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
      expect(t.entries()).toEqual([]);
    });

    it("refuses a bask of a project that is not eating, and an eat of one that is", async () => {
      const t = operatorSetup();
      await t.say({ action: "bask", reason: "pause" });
      expect(t.saidInChat("bask refused: app is not eating")).toBe(true);
      expect(t.eat().state).toBe("idle");
      t.heart.economy.setEat("app", "eating", null);
      await t.say({ action: "eat", reason: "go" });
      expect(t.saidInChat("eat refused: app is already eating")).toBe(true);
      expect(t.entries()).toEqual([]);
    });

    it("refuses resume_quota when nothing is paused for quota", async () => {
      const t = operatorSetup();
      await t.say({ action: "resume_quota", reason: "go" });
      expect(t.saidInChat("resume_quota refused: Nothing of app is paused for quota.")).toBe(true);
      expect(t.entries()).toEqual([]);
    });

    it("refuses interview actions without a lick all, or on an entry in the wrong state", async () => {
      const t = operatorSetup();
      await t.say({ action: "pause_interviews", reason: "quota" });
      expect(t.saidInChat("pause_interviews refused: no lick all is running in app")).toBe(true);
      t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
      t.add(1, "backlog");
      t.add(2, "backlog");
      await t.heart.command("app", "lick", "all");
      await t.settle();
      await t.say({ action: "resume_interviews", reason: "go" });
      expect(t.saidInChat("resume_interviews refused: lick all in app is running, not paused")).toBe(true);
      await t.say({ action: "requeue_interview", card: "APP-2", reason: "again" });
      expect(t.saidInChat("requeue_interview refused: APP-2 is queued, not skipped or failed")).toBe(true);
      await t.say({ action: "skip_interview", card: "APP-7", reason: "later" });
      expect(t.saidInChat("skip_interview refused: APP-7 is not in app's lick all queue")).toBe(true);
      expect(t.states()).toEqual(["APP-1:open", "APP-2:queued"]);
      expect(t.entries()).toEqual([]);
    });
  });

  describe("the interview queue", () => {
    async function licking() {
      const t = operatorSetup();
      t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
      for (let n = 1; n <= 3; n++) t.add(n, "backlog");
      await t.heart.command("app", "lick", "all");
      await t.settle();
      expect(t.states()).toEqual(["APP-1:open", "APP-2:queued", "APP-3:queued"]);
      return t;
    }

    it("pause_interviews opens no new chat while the open one continues; resume_interviews reopens it", async () => {
      const t = await licking();
      await t.say({ action: "pause_interviews", reason: "the session window is nearly full" });
      expect(t.view()?.state).toBe("paused");
      expect(t.heart.sessions.chats.forCard("app", "APP-1")).toBeDefined();
      // The open interview ends: its slot stays empty while the queue is paused.
      t.heart.interviews.drop("app", "APP-1");
      await t.settle();
      expect(t.states()).toEqual(["APP-2:queued", "APP-3:queued"]);
      await t.heart.interviews.pumpAll();
      expect(t.states()).toEqual(["APP-2:queued", "APP-3:queued"]);

      await t.say({ action: "resume_interviews", reason: "the window reset" });
      await t.settle();
      expect(t.view()?.state).toBe("running");
      expect(t.states()).toEqual(["APP-2:open", "APP-3:queued"]);
      expect(t.entries().map((e) => e.action)).toEqual(["pause_interviews", "resume_interviews"]);
    });

    it("undoes a pause from the digest by resuming, and a resume by pausing", async () => {
      const t = await licking();
      await t.say({ action: "pause_interviews", reason: "hold" });
      await t.heart.undo(t.last()?.id ?? "");
      expect(t.view()?.state).toBe("running");
      await t.say({ action: "pause_interviews", reason: "hold again" });
      await t.say({ action: "resume_interviews", reason: "go" });
      await t.heart.undo(t.last()?.id ?? "");
      expect(t.view()?.state).toBe("paused");
    });

    it("skip_interview frees the open entry's slot and marks it skipped; requeue_interview puts it back", async () => {
      const t = await licking();
      const chat = t.heart.sessions.chats.forCard("app", "APP-1")?.sessionId ?? "";
      await t.say({ action: "skip_interview", card: "APP-1", reason: "needs the spec first" });
      await t.settle();
      expect(t.view()?.skipped).toEqual(["APP-1"]);
      expect(t.states()).toEqual(["APP-2:open", "APP-3:queued"]);
      expect(t.heart.sessions.chats.get(chat)?.info.archivedAt).toBeTruthy();
      expect(t.last()).toMatchObject({ action: "skip_interview", card: "APP-1", undoable: true });

      await t.say({ action: "requeue_interview", card: "APP-1", reason: "the spec is in" });
      await t.settle();
      expect(t.view()?.skipped).toEqual([]);
      expect(t.states()).toEqual(["APP-2:open", "APP-3:queued", "APP-1:queued"]);
    });

    it("undoes a skip from the digest by requeueing, and a requeue by skipping", async () => {
      const t = await licking();
      await t.say({ action: "skip_interview", card: "APP-3", reason: "later" });
      const skip = t.last();
      const digest = await t.heart.digestOf("app");
      expect(digest.items.find((i) => i.ref === skip?.id)?.verbs).toContain("undo");
      await t.heart.undo(skip?.id ?? "");
      expect(t.view()?.skipped).toEqual([]);
      expect(t.states()).toEqual(["APP-1:open", "APP-2:queued", "APP-3:queued"]);

      await t.say({ action: "skip_interview", card: "APP-3", reason: "later" });
      await t.say({ action: "requeue_interview", card: "APP-3", reason: "now" });
      await t.heart.undo(t.last()?.id ?? "");
      expect(t.view()?.skipped).toEqual(["APP-3"]);
    });

    it("requeue_interview puts an interview that gave up back in the queue", async () => {
      const t = await licking();
      const chat = t.heart.sessions.chats.forCard("app", "APP-1")?.sessionId ?? "";
      t.heart.interviews.giveUp(chat, "its actions kept failing");
      await t.settle();
      expect(t.states()).toEqual(["APP-2:open", "APP-1:waiting", "APP-3:queued"]);
      await t.say({ action: "requeue_interview", card: "APP-1", reason: "the cause is fixed" });
      await t.settle();
      expect(t.states()).toEqual(["APP-2:open", "APP-3:queued", "APP-1:queued"]);
      expect(t.heart.interviews.gaveUp("app")).toEqual([]);
      expect(t.heart.sessions.chats.get(chat)?.info.archivedAt).toBeTruthy();
    });
  });
});
