import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

const idea = (id: string, description = "What it is about.") => ({
  id,
  title: `Idea ${id}`,
  repo: "web",
  type: "feat",
  backlog: "near-term",
  description,
});

/** A head that answers each message with the block given to `say`. */
function head() {
  let next = "ok";
  const env = setup({
    respond: (opts) => {
      if (opts.level === "planner") {
        const answer = next;
        next = "ok";
        return answer;
      }
      return opts.level === "investigator" ? approve : report("done", { lessons: [] });
    },
    writes: { "src/a.ts": "a\n" },
  });
  const session = env.heart.head("app");
  const say = async (action: unknown) => {
    next = block(action);
    await env.heart.chat(session.id, "do it");
  };
  const append = (card: string, text: string, extra: Record<string, unknown> = {}) =>
    say({ action: "update_card", card, reason: "more", changes: { descriptionAppend: text, ...extra } });
  const chat = () =>
    env.heart.sessions
      .messages(session.id)
      .filter((m) => m.role === "system")
      .map((m) => m.text)
      .join("\n");
  const card = (id: string) => env.backend.cards.get(`app/${id}`);
  const entry = () => env.heart.undoLog.list("app").find((e) => e.action === "update_card");
  return { ...env, say, append, chat, card, entry };
}

describe("update_card with descriptionAppend", () => {
  it("adds to a backlog card's description after a blank line, naming the field where it is recorded", async () => {
    const t = head();
    await t.say({ action: "create_cards", cards: [idea("APP-1")] });
    await t.append("APP-1", "Also this.");
    expect(t.card("APP-1")?.description).toBe("What it is about.\n\nAlso this.");
    expect(t.backend.comments.at(-1)?.body).toContain(
      "### boros updated this card\n\nChanged: descriptionAppend.",
    );
    expect(t.entry()?.summary).toContain("descriptionAppend: Also this.");
  });

  it("adds to the description of a card that is not in the backlog", async () => {
    const t = head();
    await t.say({ action: "create_cards", cards: [newCard("APP-1", { description: "Before." })] });
    await t.append("APP-1", "After.");
    expect(t.card("APP-1")).toMatchObject({ status: "ready", description: "Before.\n\nAfter." });
  });

  it("makes the appended text the description of a card that has none", async () => {
    const t = head();
    await t.say({ action: "create_cards", cards: [newCard("APP-1")] });
    await t.append("APP-1", "Only this.");
    expect(t.card("APP-1")?.description).toBe("Only this.");
  });

  it.each([
    {
      name: "both description and descriptionAppend",
      text: "More.",
      extra: { description: "Other." },
      why: "give description or descriptionAppend, not both",
    },
    { name: "a result over the length limit", text: "x".repeat(7_999), extra: {}, why: "<=8000" },
    {
      name: "a heading that would split the issue body",
      text: "## Acceptance criteria",
      extra: {},
      why: "must not contain the headings",
    },
  ])("refuses $name, leaving the card unchanged", async ({ text, extra, why }) => {
    const t = head();
    await t.say({ action: "create_cards", cards: [idea("APP-1")] });
    await t.append("APP-1", text, extra);
    expect(t.card("APP-1")?.description).toBe("What it is about.");
    expect(t.chat()).toContain(why);
    expect(t.entry()).toBeUndefined();
  });

  it("is undone from the digest, restoring the previous description", async () => {
    const t = head();
    await t.say({ action: "create_cards", cards: [idea("APP-1")] });
    await t.append("APP-1", "Also this.");
    await t.heart.undo(t.entry()?.id ?? "");
    expect(t.card("APP-1")?.description).toBe("What it is about.");
  });
});
