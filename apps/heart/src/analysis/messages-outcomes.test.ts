import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { brain, newCard, setup, stopHeart, until } from "../../test/heart-setup";
import { memoryStore } from "../memory/actions";
import type { StartOptions } from "../runtimes/types";
import { applyMessagesOutcomes, outcomeResults } from "./messages-outcomes";
import { recoverInterrupted } from "./session";

afterEach(stopHeart);

const isAnalysis = (opts: StartOptions) => opts.instructions.includes("You are a boros analysis session");
const said = (quote: string) => ({ source: "user_message", ref: "chat app head, 2026-12-20 10:02", quote });
const finding = (title: string, evidence: unknown[]) => ({
  title,
  detail: `${title}: checked`,
  severity: "low",
  evidence,
  proposals: [],
});

/** A messages analysis reply: its report and its boros-messages block. */
const reply = (findings: unknown[], outcomes: unknown[]) =>
  [
    "Done.",
    "```boros-analysis",
    JSON.stringify({ type: "messages", summary: "The user stated what they want.", findings }),
    "```",
    "```boros-messages",
    JSON.stringify({ outcomes }),
    "```",
  ].join("\n");

/** A heart whose messages analysis answers with `text`, run in `project`; resolves once its report was handled. */
async function analysed(
  text: string,
  project = "app",
  prepare: (t: ReturnType<typeof setup>) => void = () => {},
) {
  const t = setup({ respond: (opts) => (isAnalysis(opts) ? text : "ok") });
  prepare(t);
  const chat = t.heart.startAnalysis(project, "messages").id;
  await t.heart.idle();
  return { ...t, chat };
}

const backlogCard = (id: string, status: Card["status"]) =>
  Card.parse({
    ...newCard(id),
    title: `Card ${id}: export the board`,
    project: "app",
    status,
    backlog: status === "backlog" ? "near-term" : undefined,
    writeScope: [],
    acceptance: [],
    description: "Export the board as CSV.",
    createdAt: "2026-01-01T00:00:00Z",
  });

describe("messages analysis outcomes (boros#795)", () => {
  it("saves a stated preference as a memory item with its source message", async () => {
    const t = await analysed(
      reply(
        [finding("The user wants short answers", [said("keep your answers short, please")])],
        [
          {
            kind: "preference",
            finding: 0,
            name: "short-answers",
            description: "The user wants short answers",
            type: "preference",
            body: "Keep answers short.",
          },
        ],
      ),
    );
    const item = memoryStore(t.heart)
      .list({ project: "app" })
      .items.find((i) => i.name === "short-answers");
    expect(item?.body).toBe("Keep answers short.");
    expect(item?.source).toContain("keep your answers short, please");
    expect(item?.source).toContain("chat app head, 2026-12-20 10:02");
    expect(outcomeResults(t.heart, t.chat)?.results).toEqual([
      expect.objectContaining({ outcome: 0, state: "applied" }),
    ]);
  });

  it("updates the existing item on the same subject instead of saving a contradicting one", async () => {
    const t = await analysed(
      reply(
        [finding("The user wants English answers now", [said("answer in English from now on")])],
        [
          {
            kind: "preference",
            finding: 0,
            name: "reply-language",
            description: "Which language to answer in",
            type: "rule",
            body: "Answer in English.",
          },
        ],
      ),
      "app",
      (t) =>
        memoryStore(t.heart).write(
          { project: "app" },
          {
            name: "reply-language",
            description: "Which language",
            type: "rule",
            body: "Answer in Portuguese.",
          },
        ),
    );
    const items = memoryStore(t.heart).list({ project: "app" }).items;
    expect(items.filter((i) => i.description.includes("language"))).toHaveLength(1);
    const item = items.find((i) => i.name === "reply-language");
    expect(item?.body).toBe("Answer in English.");
    expect(item?.source).toContain("answer in English from now on");
  });

  it("creates a card that edits docs/principles.md for a stated principle about how boros runs", async () => {
    const t = await analysed(
      reply(
        [finding("boros should never wait on the user", [said("boros must never stop to ask me")])],
        [
          {
            kind: "principle",
            finding: 0,
            title: "never wait on the user",
            principle: "boros decides and the user audits; it never stops to ask.",
          },
        ],
      ),
      "boros",
      (t) =>
        t.heart.projects.upsert({
          slug: "boros",
          name: "boros",
          repos: [{ name: "boros", path: t.code, github: "me/boros" }],
        }),
    );
    const cards = [...t.backend.cards.values()].filter((c) => c.project === "boros");
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card?.title).toBe("Principles: never wait on the user");
    expect(card?.type).toBe("docs");
    expect(card?.status).toBe("backlog");
    expect(card?.description).toContain("Edit docs/principles.md");
    expect(card?.description).toContain("boros must never stop to ask me");
  });

  it("creates a near-term backlog card for a feature request", async () => {
    const t = await analysed(
      reply(
        [finding("The user asked for a dark theme", [said("can we get a dark theme?")])],
        [{ kind: "request", finding: 0, title: "Dark theme", description: "Offer a dark theme in the app." }],
      ),
    );
    const card = [...t.backend.cards.values()].find((c) => c.title === "Dark theme");
    expect(card?.status).toBe("backlog");
    expect(card?.backlog).toBe("near-term");
    expect(card?.repo).toBe("web");
    expect(card?.description).toContain("can we get a dark theme?");
  });

  it("joins a feature request to the open card that covers it", async () => {
    const t = await analysed(
      reply(
        [finding("The user asked again for a CSV export", [said("I still need the CSV export")])],
        [
          {
            kind: "request",
            finding: 0,
            title: "CSV export",
            description: "Export the board as CSV.",
            joins: "APP-1",
          },
        ],
      ),
      "app",
      (t) => t.backend.cards.set("app/APP-1", backlogCard("APP-1", "backlog")),
    );
    const cards = [...t.backend.cards.values()].filter((c) => c.project === "app");
    expect(cards).toHaveLength(1);
    expect(cards[0]?.description).toContain("Asked again: Export the board as CSV.");
    expect(cards[0]?.description).toContain("I still need the CSV export");
  });

  it("creates a new card when the card a request names is already done", async () => {
    const t = await analysed(
      reply(
        [finding("The user asked again for a CSV export", [said("the CSV export is gone")])],
        [
          {
            kind: "request",
            finding: 0,
            title: "CSV export again",
            description: "Export the board.",
            joins: "APP-1",
          },
        ],
      ),
      "app",
      (t) => t.backend.cards.set("app/APP-1", backlogCard("APP-1", "done")),
    );
    expect(t.backend.cards.get("app/APP-1")?.description).toBe("Export the board as CSV.");
    const created = [...t.backend.cards.values()].find((c) => c.title === "CSV export again");
    expect(created?.backlog).toBe("near-term");
  });

  it("runs each outcome of a report once", async () => {
    const text = reply(
      [finding("The user asked for a dark theme", [said("dark theme please")])],
      [{ kind: "request", finding: 0, title: "Dark theme", description: "Offer a dark theme." }],
    );
    const t = await analysed(text);
    expect(await applyMessagesOutcomes(t.heart, t.chat, text)).toEqual([]);
    expect([...t.backend.cards.values()].filter((c) => c.title === "Dark theme")).toHaveLength(1);
  });

  it("refuses an outcome whose finding quotes no user message", async () => {
    const t = await analysed(
      reply(
        [finding("Cards overlap", [{ source: "inspector", ref: "inspect_cards", quote: "APP-1" }])],
        [{ kind: "request", finding: 0, title: "Dark theme", description: "Offer a dark theme." }],
      ),
    );
    expect(outcomeResults(t.heart, t.chat)?.results).toEqual([
      { outcome: 0, state: "failed", result: "finding 0 quotes no user message" },
    ]);
    expect([...t.backend.cards.values()]).toHaveLength(0);
  });

  it("finishes a card outcome a restart interrupted, once, and records it", async () => {
    const text = reply(
      [finding("The user asked for a dark theme", [said("dark theme please")])],
      [{ kind: "request", finding: 0, title: "Dark theme", description: "Offer a dark theme." }],
    );
    const t = setup({ respond: (opts) => (isAnalysis(opts) ? text : "ok") });
    const run = t.heart.runBatch;
    // The process stops while the batch runs: nothing after it happens in this heart.
    Object.assign(t.heart, { runBatch: (_id: string) => new Promise<never>(() => {}) });
    const chat = t.heart.startAnalysis("app", "messages").id;
    await until(() => outcomeResults(t.heart, chat)?.results[0]?.state === "running");
    const batch = outcomeResults(t.heart, chat)?.results[0]?.batch ?? "";
    // The restarted heart resumes the heads' batches the previous process left.
    Object.assign(t.heart, { runBatch: run });
    t.heart.liveBatches.delete(batch);
    t.heart.resumeHeadBatches();
    await until(() => [...t.backend.cards.values()].some((c) => c.title === "Dark theme"));
    await until(() => !t.heart.liveBatches.has(batch));
    recoverInterrupted(t.heart, chat);
    const [result] = outcomeResults(t.heart, chat)?.results ?? [];
    expect(result?.state).toBe("applied");
    expect(result?.result).toMatch(/^created /);
    expect(await applyMessagesOutcomes(t.heart, chat, text)).toEqual([]);
    expect([...t.backend.cards.values()].filter((c) => c.title === "Dark theme")).toHaveLength(1);
  });

  it("tells the analysis session and the head that the heart applies a messages report's outcomes", () => {
    const read = (rel: string) => readFileSync(join(brain, rel), "utf8");
    expect(read("analyses/messages.md")).toContain("```boros-messages");
    expect(read("protocols/analysis.md")).toContain("`boros-messages` block");
    expect(read("protocols/analysis.md")).toContain(
      "the heart applies those itself as soon as your report is",
    );
    expect(read("head.md")).toContain("A `messages` report also carries outcomes");
  });
});
