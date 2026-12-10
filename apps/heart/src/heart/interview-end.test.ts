import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, newCard, setup, stopHeart, until } from "../../test/heart-setup";

afterEach(stopHeart);

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;
const promote = (card: string) =>
  block({
    action: "promote_card",
    card,
    fields: { risk: "low", writeScope: ["src/**"], acceptance: ["it works"], tokenBudget: 300000 },
  });
const keep = (card: string) => block({ action: "keep_card", card, reason: `${card} waits for the new API` });
const cancel = (card: string) => block({ action: "cancel_card", card, reason: "not wanted" });

type Ending = "promote" | "keep" | "drop" | "none";

/** Heads answer "lick APP-n: …" by concluding the interview as `endings` says (none: they only reply). */
function interviewSetup(endings: Record<string, Ending> = {}) {
  const env = setup({
    respond: (opts, text) => {
      if (opts.level !== "planner") return "ok";
      const lick = /lick (APP-\d+): [^\n]*$/.exec(text);
      if (!lick) return "ok";
      const id = lick[1] as string;
      switch (endings[id] ?? "none") {
        case "promote":
          return `Done.\n${promote(id)}`;
        case "keep":
          return `Not now.\n${keep(id)}`;
        case "drop":
          return `Dropped.\n${cancel(id)}`;
        case "none":
          return "Let us talk about it.";
      }
    },
  });
  const add = (n: number, extra: Partial<Card> = {}) => {
    const id = `APP-${n}`;
    env.backend.cards.set(
      `app/${id}`,
      Card.parse({
        ...newCard(id),
        project: "app",
        status: "backlog",
        backlog: "near-term",
        writeScope: [],
        acceptance: [],
        createdAt: `2026-01-0${n}T00:00:00Z`,
        ...extra,
      }),
    );
  };
  const chatOf = (card: string) => env.heart.sessions.chats.latestForCard("app", card);
  const archived = (card: string) => Boolean(chatOf(card)?.info.archivedAt);
  const sessionState = (card: string) => env.heart.sessions.get(chatOf(card)?.sessionId ?? "")?.state;
  const comments = (card: string) => env.backend.comments.filter((c) => c.card === card).map((c) => c.body);
  const status = (card: string) => env.backend.cards.get(`app/${card}`)?.status;
  /** The board's "Lick this": the card's own chat, outside lick all. */
  const lickThis = async (card: string) => {
    await env.heart.openCardChat("app", card, `lick ${card}: Card ${card}`);
  };
  const settle = async () => {
    await env.heart.idle();
    await env.heart.interviews.idle();
    await new Promise((r) => setTimeout(r, 20));
    await env.heart.interviews.idle();
    await env.heart.idle();
  };
  return { ...env, add, chatOf, archived, sessionState, comments, status, lickThis, settle };
}

describe("an interview ends when it decides (FIX-51)", () => {
  // The UI-33 case: a card licked on its own ("Lick this"), outside lick all, kept its chat open after the promotion.
  it("ends the session and archives the chat of a Lick this interview that promotes the card", async () => {
    const t = interviewSetup({ "APP-1": "promote" });
    t.add(1);
    await t.lickThis("APP-1");
    await until(() => t.archived("APP-1"));
    await t.settle();

    expect(t.status("APP-1")).toBe("ready");
    expect(t.archived("APP-1")).toBe(true);
    expect(t.sessionState("APP-1")).toBe("ended");
    const link = `/p/app/chat/${t.chatOf("APP-1")?.sessionId}`;
    expect(t.comments("APP-1").some((c) => c.includes(link))).toBe(true);
  });

  it("keeps a card in the backlog: records why on the card, lists it in the digest and ends the interview", async () => {
    const t = interviewSetup({ "APP-1": "keep" });
    t.add(1);
    await t.lickThis("APP-1");
    await until(() => t.archived("APP-1"));
    await t.settle();

    expect(t.status("APP-1")).toBe("backlog");
    expect(t.sessionState("APP-1")).toBe("ended");
    const link = `/p/app/chat/${t.chatOf("APP-1")?.sessionId}`;
    expect(
      t.comments("APP-1").some((c) => c.includes("APP-1 waits for the new API") && c.includes(link)),
    ).toBe(true);
    const item = (await t.heart.digestOf("app")).items.find((i) => i.card === "APP-1");
    expect(item?.kind).toBe("note");
    expect(item?.title).toContain("kept in the backlog");
    expect(item?.detail).toBe("APP-1 waits for the new API");
  });

  it("ends the interview that drops its card", async () => {
    const t = interviewSetup({ "APP-1": "drop" });
    t.add(1);
    await t.lickThis("APP-1");
    await until(() => t.archived("APP-1"));
    await t.settle();

    expect(t.status("APP-1")).toBe("cancelled");
    expect(t.sessionState("APP-1")).toBe("ended");
  });

  it("finishes lick all when every interview concluded, whatever the outcome", async () => {
    const t = interviewSetup({ "APP-1": "promote", "APP-2": "keep", "APP-3": "drop" });
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    for (let n = 1; n <= 3; n++) t.add(n);
    await t.heart.command("app", "lick", "all");
    await until(() => t.heart.notifier.list().some((n) => n.event === "lick.finished"));
    await t.settle();

    expect(t.heart.interviews.view("app")).toBeNull();
    expect(["APP-1", "APP-2", "APP-3"].map(t.status)).toEqual(["ready", "backlog", "cancelled"]);
    expect(["APP-1", "APP-2", "APP-3"].map(t.sessionState)).toEqual(["ended", "ended", "ended"]);
    const url = t.heart.notifier.list().find((n) => n.event === "lick.finished")?.url ?? "";
    const summary = await t.heart.runs.summary("app", Number(url.split("/").at(-1)));
    expect(summary?.interviewed.map((i) => [i.card, i.outcome])).toEqual([
      ["APP-1", "promoted"],
      ["APP-2", "backlog"],
      ["APP-3", "cancelled"],
    ]);
  });

  it("takes a queued card out of lick all when another chat keeps it in the backlog", async () => {
    const t = interviewSetup();
    t.settings.update({ interview: { maxParallel: { autonomous: 1 } } });
    t.add(1);
    t.add(2);
    await t.heart.command("app", "lick", "all");
    await t.settle();

    await t.heart.execute("app", { action: "keep_card", card: "APP-2", reason: "later" });
    await t.settle();
    expect(t.heart.interviews.view("app")?.entries.map((e) => e.card)).toEqual(["APP-1"]);
  });

  it("refuses to keep a card that is not in the backlog", async () => {
    const t = interviewSetup();
    t.add(1, { status: "ready" });
    await expect(t.heart.execute("app", { action: "keep_card", card: "APP-1", reason: "x" })).rejects.toThrow(
      "not in the backlog",
    );
  });

  it("ends the interview when the card leaves the backlog on GitHub", async () => {
    const t = interviewSetup();
    t.add(1);
    await t.lickThis("APP-1");
    await t.settle();

    const card = t.backend.cards.get("app/APP-1") as Card;
    t.backend.cards.set("app/APP-1", { ...card, status: "ready" });
    await t.heart.cards(t.heart.projects.get("app"));
    await t.settle();
    expect(t.archived("APP-1")).toBe(true);
    expect(t.sessionState("APP-1")).toBe("ended");
  });

  it("keeps an interview that has not concluded open", async () => {
    const t = interviewSetup();
    t.add(1);
    await t.lickThis("APP-1");
    await t.settle();
    await t.heart.resumeInterviews();
    await t.settle();
    expect(t.archived("APP-1")).toBe(false);
  });
});

describe("interviews left open after a conclusion, on the first boot (FIX-51)", () => {
  /** A chat as the old heart left it: the card is Ready in the cache already, no transition will be seen. */
  async function leftOpen(t: ReturnType<typeof interviewSetup>, n: number, message: string) {
    t.add(n, { status: "ready" });
    await t.heart.cards(t.heart.projects.get("app"));
    await t.heart.openCardChat("app", `APP-${n}`, message);
    await t.settle();
  }

  it("ends and archives them, once", async () => {
    const t = interviewSetup();
    await leftOpen(t, 1, "lick APP-1: Card APP-1");
    await t.heart.resumeInterviews();
    await t.settle();
    expect(t.archived("APP-1")).toBe(true);
    expect(t.sessionState("APP-1")).toBe("ended");
    const link = `/p/app/chat/${t.chatOf("APP-1")?.sessionId}`;
    expect(t.comments("APP-1").some((c) => c.includes(link))).toBe(true);

    await leftOpen(t, 2, "lick APP-2: Card APP-2");
    await t.heart.resumeInterviews();
    await t.settle();
    expect(t.archived("APP-2")).toBe(false);
  });

  it("leaves a chat about a card that was never an interview", async () => {
    const t = interviewSetup();
    await leftOpen(t, 1, "why did APP-1 fail?");
    await t.heart.resumeInterviews();
    await t.settle();
    expect(t.archived("APP-1")).toBe(false);
    expect(chatSays(t.heart, t.chatOf("APP-1")?.sessionId ?? "", "why did APP-1 fail?")).toBe(true);
  });
});
