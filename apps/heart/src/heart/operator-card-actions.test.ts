import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, chatSays, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { NO_REVIEWER_ANSWER } from "../pipeline/runner/reviewing";

afterEach(stopHeart);

describe("head operator actions, part 2 (HEART-156)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
  const question = (q: string) =>
    `I cannot tell yet.\n\`\`\`boros-question\n${JSON.stringify({ question: q })}\n\`\`\``;

  /**
   * A project whose Boros Head sends the action `say` set. With `reviewerAsks`, the reviewer asks a question instead
   * of its first verdict and approves once it gets an answer; with `blockFirst`, the first fang reports blocked.
   */
  function cardSetup({ reviewerAsks = false, blockFirst = false } = {}) {
    let headAction: unknown = null;
    let fangs = 0;
    /** What the reviewers were sent after their first message. */
    const reviewerHeard: string[] = [];
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return text.endsWith("do it") && headAction ? `On it.\n${block(headAction)}` : "ok";
        if (opts.level === "investigator") {
          if (text.startsWith("Review the change now"))
            return reviewerAsks ? question("Is the new flag in the card's scope?") : approve;
          reviewerHeard.push(text);
          return approve;
        }
        fangs++;
        mkdirSync(join(opts.cwd, "src"), { recursive: true });
        writeFileSync(join(opts.cwd, `src/f${fangs}.ts`), `${fangs}\n`);
        return blockFirst && fangs === 1
          ? report("blocked", { summary: "the build tool is missing" })
          : report("done", { lessons: [] });
      },
    });
    const head = env.heart.head("app");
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
    const card = (n: number) => env.backend.cards.get(`app/APP-${n}`);
    const entries = () => env.heart.undoLog.list("app");
    const last = () => entries().at(-1);
    const saidInChat = (text: string) => chatSays(env.heart, head.id, text);
    const digestVerbs = async (ref: string | undefined) =>
      (await env.heart.digestOf("app")).items.find((i) => i.ref === ref)?.verbs;
    const fangBrief = () =>
      env.fake.sessions.filter((o) => o.level === "executor").at(-1)?.instructions ?? "";
    return { ...env, head, say, add, card, entries, last, saidInChat, digestVerbs, fangBrief, reviewerHeard };
  }

  describe("reply_reviewer", () => {
    it("answers a reviewer that waits for an answer, as reply_fang answers a fang, without undo", async () => {
      const t = cardSetup({ reviewerAsks: true });
      t.add(1, "ready");
      await t.heart.command("app", "bite", "APP-1");
      await until(() => t.heart.runner.reviewerWaiting("app", "APP-1") !== null);
      const reviewer = t.heart.runner.reviewerWaiting("app", "APP-1") ?? "";
      expect(t.heart.runner.question(reviewer)).toBe("Is the new flag in the card's scope?");

      await t.say({ action: "reply_reviewer", card: "APP-1", text: "Yes: criterion 2 asks for the flag." });
      await t.heart.idle();
      expect(t.card(1)?.status).toBe("done");
      expect(t.reviewerHeard).toEqual([expect.stringContaining("Yes: criterion 2 asks for the flag.")]);
      expect(chatSays(t.heart, reviewer, "Yes: criterion 2 asks for the flag.")).toBe(true);
      const entry = t.last();
      expect(entry).toMatchObject({ action: "reply_reviewer", card: "APP-1", undoable: false });
      expect(entry?.summary).toContain("Yes: criterion 2 asks for the flag.");
      expect(await t.digestVerbs(entry?.id)).not.toContain("undo");
    });

    it("refuses when no reviewer of the card waits, and changes nothing", async () => {
      const t = cardSetup();
      t.add(1, "ready");
      await t.say({ action: "reply_reviewer", card: "APP-1", text: "Yes." });
      expect(t.saidInChat("no reviewer of APP-1 waits for an answer")).toBe(true);
      expect(t.entries()).toEqual([]);
      expect(t.card(1)?.status).toBe("ready");
    });

    it("refuses an unknown card with the reason", async () => {
      const t = cardSetup();
      await t.say({ action: "reply_reviewer", card: "APP-9", text: "Yes." });
      expect(t.saidInChat("app has no card APP-9")).toBe(true);
      expect(t.entries()).toEqual([]);
    });

    it("lets a reviewer nobody answers give its verdict after the stall time", async () => {
      const t = cardSetup({ reviewerAsks: true });
      t.settings.update({ supervision: { stallMinutes: 0.002 } });
      t.add(1, "ready");
      await t.heart.command("app", "bite", "APP-1");
      await t.heart.idle();
      expect(t.card(1)?.status).toBe("done");
      expect(t.reviewerHeard).toEqual([NO_REVIEWER_ANSWER]);
      expect(t.entries()).toEqual([]);
    });
  });

  describe("retry_card with an instruction", () => {
    it("gives the fang the instruction with the reason, and audits both with undo", async () => {
      const t = cardSetup({ blockFirst: true });
      t.add(1, "ready");
      await t.heart.command("app", "bite", "APP-1");
      await t.heart.idle();
      expect(t.card(1)?.status).toBe("blocked");

      await t.say({
        action: "retry_card",
        card: "APP-1",
        reason: "the tool is installed now",
        instruction: "run the build before the tests",
      });
      expect(t.card(1)?.status).toBe("ready");
      const entry = t.last();
      expect(entry).toMatchObject({ action: "retry_card", card: "APP-1", undoable: true });
      expect(entry?.summary).toContain("the tool is installed now");
      expect(entry?.summary).toContain("run the build before the tests");
      expect(await t.digestVerbs(entry?.id)).toContain("undo");

      await t.heart.command("app", "bite", "APP-1");
      await t.heart.idle();
      expect(t.card(1)?.status).toBe("done");
      expect(t.fangBrief()).toContain("**Why it is retried:** the tool is installed now");
      expect(t.fangBrief()).toContain("**Instruction:** run the build before the tests");
    });

    it("refuses a card that is not blocked with the reason, and changes nothing", async () => {
      const t = cardSetup();
      t.add(1, "backlog");
      await t.say({ action: "retry_card", card: "APP-1", reason: "go", instruction: "do it right" });
      expect(t.saidInChat("APP-1 is backlog, not blocked")).toBe(true);
      expect(t.card(1)?.status).toBe("backlog");
      expect(t.entries()).toEqual([]);
    });

    it("refuses an unknown card with the reason", async () => {
      const t = cardSetup();
      await t.say({ action: "retry_card", card: "APP-9", reason: "go", instruction: "do it right" });
      expect(t.saidInChat("app has no card APP-9")).toBe(true);
      expect(t.entries()).toEqual([]);
    });
  });

  describe("setting a card's version, lane, priority and rank", () => {
    it("sets the version (the issue's milestone), audits it with its reason, and its undo restores it", async () => {
      const t = cardSetup();
      t.add(1, "ready");
      await t.say({
        action: "update_card",
        card: "APP-1",
        reason: "it ships later",
        changes: { version: "v0.5" },
      });
      expect(t.card(1)?.version).toBe("v0.5");
      const entry = t.last();
      expect(entry).toMatchObject({ action: "update_card", card: "APP-1", undoable: true });
      expect(entry?.summary).toContain("it ships later");
      expect(entry?.summary).toContain("version v0.5");
      expect(await t.digestVerbs(entry?.id)).toContain("undo");

      await t.heart.undo(entry?.id ?? "");
      expect(t.card(1)?.version).toBe("v1");
    });

    it("moves a backlog card to the other lane, audits it, and its undo moves it back", async () => {
      const t = cardSetup();
      t.add(1, "backlog");
      await t.say({
        action: "update_card",
        card: "APP-1",
        reason: "not soon",
        changes: { lane: "long-term" },
      });
      expect(t.card(1)?.backlog).toBe("long-term");
      const entry = t.last();
      expect(entry?.summary).toContain("not soon");
      expect(entry?.summary).toContain("lane long-term");
      expect(await t.digestVerbs(entry?.id)).toContain("undo");

      await t.heart.undo(entry?.id ?? "");
      expect(t.card(1)?.backlog).toBe("near-term");
    });

    it("sets the priority level and rank, audits them with the reason, and its undo restores them", async () => {
      const t = cardSetup();
      t.add(1, "ready");
      await t.say({
        action: "update_card",
        card: "APP-1",
        reason: "it unblocks the release",
        changes: { priority: "high", rank: 2 },
      });
      expect(t.card(1)).toMatchObject({ priority: "high", rank: 2 });
      const entry = t.last();
      expect(entry?.summary).toContain("it unblocks the release");
      expect(entry?.summary).toContain("priority high");
      expect(entry?.summary).toContain("rank 2");
      expect(await t.digestVerbs(entry?.id)).toContain("undo");

      await t.heart.undo(entry?.id ?? "");
      expect(t.card(1)).toMatchObject({ priority: "normal", rank: null });
    });

    it("refuses a lane on a card that left the backlog, and changes nothing", async () => {
      const t = cardSetup();
      t.add(1, "ready");
      await t.say({ action: "update_card", card: "APP-1", reason: "later", changes: { lane: "long-term" } });
      expect(t.saidInChat("APP-1 is ready: only a backlog card has a lane")).toBe(true);
      expect(t.card(1)?.backlog).toBeUndefined();
      expect(t.entries()).toEqual([]);
    });

    it("refuses a version on a finished card, and changes nothing", async () => {
      const t = cardSetup();
      t.add(1, "cancelled");
      await t.say({ action: "update_card", card: "APP-1", reason: "later", changes: { version: "v0.5" } });
      expect(t.saidInChat("APP-1 is already cancelled")).toBe(true);
      expect(t.card(1)?.version).toBe("v1");
      expect(t.entries()).toEqual([]);
    });

    it("refuses an unknown card with the reason", async () => {
      const t = cardSetup();
      await t.say({ action: "update_card", card: "APP-9", reason: "r", changes: { priority: "high" } });
      expect(t.saidInChat("app has no card APP-9")).toBe(true);
      expect(t.entries()).toEqual([]);
    });
  });
});
