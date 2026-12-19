import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_ANALYSIS_TYPES, Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { brain, newCard, replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import type { StartOptions } from "../runtimes/types";
import { analysisTypes, readReport } from "./analysis";

afterEach(stopHeart);

const isAnalysis = (opts: StartOptions) => opts.instructions.includes("You are a boros analysis session");
const evidence = [{ source: "inspector", ref: "inspect_cards", quote: "APP-1 backlog" }];
const cancel = (card: string) => ({ action: "cancel_card", card, reason: "a duplicate" });
const reportOf = (type: string, findings: unknown[]) =>
  `Done.\n\`\`\`boros-analysis\n${JSON.stringify({ type, summary: "Two cards overlap.", findings })}\n\`\`\``;
const finding = (title: string, proposals: unknown[], ev: unknown[] = evidence) => ({
  title,
  detail: `${title}: checked`,
  severity: "medium",
  evidence: ev,
  proposals,
});

/** The analysis of `type` in the heart: its session answers each message with `answer(text, turn)`. */
function analysing(answer: (type: string, turn: number, text: string) => string, extra = {}) {
  const turns = new Map<string, number>();
  const instructions: string[] = [];
  const messages: string[] = [];
  const t = setup({
    costPerTurn: 0.25,
    respond: (opts, text) => {
      if (!isAnalysis(opts)) return "ok";
      instructions.push(opts.instructions);
      messages.push(text);
      const turn = (turns.get(opts.instructions) ?? 0) + 1;
      turns.set(opts.instructions, turn);
      return answer(typeOf(opts.instructions), turn, text);
    },
    ...extra,
  });
  const backlog = (id: string) =>
    t.backend.cards.set(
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
  const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
  return { ...t, instructions, messages, backlog, status };
}

/** The type an instruction text carries, by the heading its file starts with. */
function typeOf(instructions: string): string {
  for (const type of analysisTypes(brain)) {
    const heading = readFileSync(join(brain, "analyses", `${type}.md`), "utf8").split("\n")[0] ?? "";
    if (instructions.includes(heading)) return type;
  }
  return "";
}

describe("analysis sessions in the heart (HEART-83)", () => {
  it("runs each built-in type as its own chat on the planning role and ends with a report", async () => {
    const t = setup({
      respond: (opts) => (isAnalysis(opts) ? reportOf(typeOf(opts.instructions), []) : "ok"),
    });
    const started: Record<string, string> = {};
    for (const type of BUILTIN_ANALYSIS_TYPES) started[type] = t.heart.startAnalysis("app", type).id;
    await t.heart.idle();
    for (const type of BUILTIN_ANALYSIS_TYPES) {
      const id = started[type] as string;
      const info = t.heart.sessions.get(id);
      expect(info?.chat?.kind, type).toBe("free");
      expect(info?.title, type).toBe(`Analysis: ${type}`);
      expect(t.heart.reviewOf(id)?.report.type, type).toBe(type);
      expect(
        t.fake.sessions.some((s) => isAnalysis(s) && typeOf(s.instructions) === type),
        type,
      ).toBe(true);
    }
    const levels = t.fake.sessions.filter(isAnalysis).map((s) => s.level);
    expect(levels).toHaveLength(BUILTIN_ANALYSIS_TYPES.length);
    expect(new Set(levels)).toEqual(new Set(["investigator"]));
    expect(analysisTypes(brain)).toEqual([...BUILTIN_ANALYSIS_TYPES].sort());
  });

  it("starts an analysis from the analyze action of the head", async () => {
    const t = setup({
      respond: (opts, text) =>
        isAnalysis(opts)
          ? reportOf("backlog", [])
          : text.includes("analyse")
            ? '```boros-action\n{"action":"analyze","type":"backlog"}\n```'
            : "ok",
    });
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "please analyse the backlog");
    await t.heart.idle();
    const chat = t.heart.sessions.list("app").find((s) => s.title === "Analysis: backlog");
    expect(chat).toBeDefined();
    expect(t.heart.reviewOf(chat?.id ?? "")?.report.type).toBe("backlog");
  });

  it("refuses a report whose finding has no evidence and asks the session again", async () => {
    const t = analysing((_type, turn) =>
      turn === 1
        ? reportOf("backlog", [finding("Unproven", [], [])])
        : reportOf("backlog", [finding("Proven", [])]),
    );
    const { id } = t.heart.startAnalysis("app", "backlog");
    await t.heart.idle();
    expect(t.messages).toHaveLength(2);
    expect(t.messages[1]).toContain("Your report was refused");
    expect(t.messages[1]).toContain("a finding needs evidence");
    expect(t.heart.reviewOf(id)?.report.findings.map((f) => f.title)).toEqual(["Proven"]);
  });

  it("gives up with a message in the chat when the session never gives a valid report", async () => {
    const t = analysing(() => reportOf("backlog", [finding("Unproven", [], [])]));
    const { id } = t.heart.startAnalysis("app", "backlog");
    await t.heart.idle();
    expect(t.heart.reviewOf(id)).toBeNull();
    expect(t.heart.sessions.messages(id).some((m) => m.text.includes("gave no valid report"))).toBe(true);
  });

  it("applies each proposal on its own as an audited command, listed in the undo log", async () => {
    const t = analysing(() =>
      reportOf("backlog", [finding("One", [cancel("APP-1")]), finding("Two", [cancel("APP-2")])]),
    );
    t.backlog("APP-1");
    t.backlog("APP-2");
    const { id } = t.heart.startAnalysis("app", "backlog");
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("backlog");

    const first = await t.heart.applyFindings(id, [0]);
    expect(first.failures).toEqual([]);
    expect(t.status("APP-1")).toBe("cancelled");
    expect(t.status("APP-2")).toBe("backlog");
    expect(t.heart.reviewOf(id)?.applied).toEqual([0]);
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["cancel_card"]);

    t.heart.skipFindings(id, [1]);
    expect(t.heart.reviewOf(id)?.skipped).toEqual([1]);
    expect(t.status("APP-2")).toBe("backlog");
  });

  it("applies every proposal at once in an autonomous chat, all in the undo log", async () => {
    const t = analysing(() =>
      reportOf("backlog", [finding("One", [cancel("APP-1")]), finding("Two", [cancel("APP-2")])]),
    );
    t.backlog("APP-1");
    t.backlog("APP-2");
    const { id } = t.heart.startAnalysis("app", "backlog", "autonomous");
    await until(() => t.heart.reviewOf(id)?.applied.length === 2);
    expect(t.status("APP-1")).toBe("cancelled");
    expect(t.status("APP-2")).toBe("cancelled");
    expect(t.heart.undoLog.list("app").map((e) => e.action)).toEqual(["cancel_card", "cancel_card"]);
    const refs = (await t.heart.digestOf("app")).items.map((i) => i.ref);
    for (const entry of t.heart.undoLog.list("app")) expect(refs).toContain(entry.id);
  });

  it("keeps the analysis's sources for follow-up questions after the session restarts", async () => {
    const t = analysing((_type, turn) =>
      turn === 1 ? reportOf("backlog", []) : "Because card APP-1 overlaps.",
    );
    const { id } = t.heart.startAnalysis("app", "backlog");
    await t.heart.idle();
    const first = t.instructions.at(-1) ?? "";
    t.heart.sessions.end(id);
    await t.heart.chat(id, "why do they overlap?");
    await t.heart.idle();
    const last = t.instructions.at(-1) ?? "";
    expect(t.fake.sessions.filter(isAnalysis)).toHaveLength(2);
    expect(last).toContain("# Backlog analysis");
    expect(last).toContain("You are a boros analysis session");
    expect(typeOf(last)).toBe(typeOf(first));
    // The follow-up answer is a chat answer: it is not asked to be a report, and the report stays.
    expect(t.messages.at(-1)).toContain("why do they overlap?");
    expect(t.heart.reviewOf(id)?.report.type).toBe("backlog");
  });

  it("records the measured cost of each analysis and returns the last one per type", async () => {
    const t = analysing(() => reportOf("backlog", []), { costPerTurn: 0.25 });
    expect(t.heart.lastAnalysis("app", "backlog")).toBeNull();
    const first = t.heart.startAnalysis("app", "backlog");
    await t.heart.idle();
    expect(t.heart.lastAnalysis("app", "backlog")).toMatchObject({
      type: "backlog",
      project: "app",
      session: first.id,
      costUsd: 0.25,
    });
    const second = t.heart.startAnalysis("app", "backlog");
    await t.heart.idle();
    expect(t.heart.lastAnalysis("app", "backlog")?.session).toBe(second.id);
    expect(t.heart.lastAnalysis("app", "throughput")).toBeNull();
    // A restarted heart still has it.
    replaceHeart(new Heart({ ...t.heart.d }));
    expect(t.heart.lastAnalysis("app", "backlog")?.session).toBe(second.id);
  });
});

describe("reading a reply as a report", () => {
  it("reads a reply that only names boros-analysis, with no fenced block, as an ordinary answer", () => {
    expect(readReport("I will send the boros-analysis block next.", "backlog")).toEqual({ kind: "none" });
  });

  it("refuses a fenced block that is not a valid report", () => {
    expect(readReport("```boros-analysis\nnot json\n```", "backlog").kind).toBe("refused");
  });
});
