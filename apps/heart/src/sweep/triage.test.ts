import type { Card, Project, Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { JudgeAsk } from "../judge/judge";
import type { Finding, JudgeAnswer } from "../sessions/protocol";
import { type TriageJudge, triageFindings, triageRule } from "./triage";

const settings: Settings["sweep"] = {
  enabled: true,
  docPatterns: ["**/*.md", "docs/**"],
  judge: true,
  maxOpenItems: 5,
  maxDetailChars: 200,
  cardMinItems: 8,
  cardMaxAgeDays: 3,
  cardMaxItems: 10,
  judgeAfterFailures: 2,
  cardsPerDay: 1,
};

const project = { slug: "app", repos: [{ name: "app", path: "/repo" }] } as unknown as Project;
const card = { id: "APP-1", title: "Store data", risk: "low", repo: "app" } as unknown as Card;

const finding = (path: string, extra: Partial<Finding> = {}): Finding => ({
  title: "Something off",
  path,
  detail: `Something is off in ${path}`,
  ...extra,
});

/** A judge that answers every question with `answer(id)` and remembers what it was asked. */
function fakeJudge(answer: (id: string) => JudgeAnswer | null): TriageJudge & { asks: JudgeAsk[] } {
  const asks: JudgeAsk[] = [];
  return {
    asks,
    judge: async (ask) => {
      asks.push(ask);
      return ask.questions.flatMap((q) => {
        const a = answer(q.id);
        return a ? [a] : [];
      });
    },
  };
}

const decide = (id: string, choice: string, rationale: string): JudgeAnswer => ({
  id,
  verdict: "decide",
  choice,
  rationale,
  confidence: "high",
  reversalCost: "low",
  door: "two-way",
});

const ctx = { project, card, blocks: "none" as const, settings, openItems: 0 };

describe("sweep triage rules", () => {
  it("sweeps a finding in a documentation file by rule", () => {
    expect(triageRule(finding("docs/operations.md"), "none", settings, 0)).toEqual({
      route: "sweep",
      decidedBy: "rule",
      reason: "docs/operations.md is documentation (sweep.docPatterns)",
      kind: "docs",
    });
  });

  it("sweeps a finding the fang reports as a cleanup", () => {
    expect(triageRule(finding("src/a.ts", { kind: "cleanup" }), "none", settings, 0)).toMatchObject({
      route: "sweep",
      kind: "cleanup",
    });
  });

  it("files a bug as a card, even in a documentation file", () => {
    expect(triageRule(finding("README.md", { kind: "bug" }), "none", settings, 0)).toMatchObject({
      route: "card",
      decidedBy: "rule",
    });
  });

  it.each(["card", "everything"] as const)("files a finding that blocks %s as a card", (blocks) => {
    expect(triageRule(finding("docs/a.md", { kind: "docs" }), blocks, settings, 0)).toMatchObject({
      route: "card",
      decidedBy: "rule",
      reason: expect.stringContaining("blocks"),
    });
  });

  it("files a small finding as a card when the ledger is full", () => {
    expect(triageRule(finding("docs/a.md"), "none", settings, 5)).toMatchObject({
      route: "card",
      reason: expect.stringContaining("full"),
    });
  });

  it("files a finding with a long detail as a card", () => {
    const long = finding("src/a.ts", { kind: "cleanup", detail: "x".repeat(201) });
    expect(triageRule(long, "none", settings, 0)).toMatchObject({ route: "card" });
  });

  it("files everything as a card when the ledger is off", () => {
    expect(triageRule(finding("docs/a.md"), "none", { ...settings, enabled: false }, 0)).toMatchObject({
      route: "card",
    });
  });

  it("leaves a finding of unknown kind in code to the judge", () => {
    expect(triageRule(finding("src/a.ts"), "none", settings, 0)).toBeNull();
  });
});

describe("sweep triage with the judge", () => {
  it("records the judge's reason when it sweeps a non-obvious finding", async () => {
    const judge = fakeJudge((id) => decide(id, "sweep", "A stale comment, no behaviour changes."));
    const [t] = await triageFindings([finding("src/a.ts")], { ...ctx, judge });
    expect(t).toEqual({
      route: "sweep",
      decidedBy: "judge",
      reason: "A stale comment, no behaviour changes.",
      kind: "unknown",
    });
    expect(judge.asks[0]?.questions[0]).toMatchObject({ kind: "finding-triage", options: ["card", "sweep"] });
  });

  it("records the judge's reason when it files a card", async () => {
    const judge = fakeJudge((id) => decide(id, "card", "The retry loop never ends: a real bug."));
    const [t] = await triageFindings([finding("src/a.ts")], { ...ctx, judge });
    expect(t).toMatchObject({
      route: "card",
      decidedBy: "judge",
      reason: "The retry loop never ends: a real bug.",
    });
  });

  it("asks the judge only about findings no rule settles", async () => {
    const judge = fakeJudge((id) => decide(id, "card", "a bug"));
    const out = await triageFindings([finding("docs/a.md"), finding("src/a.ts")], { ...ctx, judge });
    expect(out.map((t) => t.route)).toEqual(["sweep", "card"]);
    expect(judge.asks[0]?.questions.map((q) => q.id)).toEqual(["finding-2"]);
  });

  it("never asks the judge about a finding that blocks something", async () => {
    const judge = fakeJudge((id) => decide(id, "sweep", "small"));
    const [t] = await triageFindings([finding("src/a.ts")], { ...ctx, blocks: "card", judge });
    expect(t).toMatchObject({ route: "card", decidedBy: "rule" });
    expect(judge.asks).toEqual([]);
  });

  it("files a card when the judge does not decide", async () => {
    const judge = fakeJudge((id) => ({ id, verdict: "research", why: "needs sources" }));
    const [t] = await triageFindings([finding("src/a.ts")], { ...ctx, judge });
    expect(t).toMatchObject({
      route: "card",
      decidedBy: "judge",
      reason: expect.stringContaining("research"),
    });
  });

  it("files a card when the judge fails", async () => {
    const judge: TriageJudge = { judge: async () => Promise.reject(new Error("down")) };
    const [t] = await triageFindings([finding("src/a.ts")], { ...ctx, judge });
    expect(t).toMatchObject({ route: "card", reason: expect.stringContaining("failed") });
  });

  it("files a card when the judge takes too long", async () => {
    const judge: TriageJudge = { judge: () => new Promise(() => {}) };
    const [t] = await triageFindings([finding("src/a.ts")], { ...ctx, judge, judgeTimeoutMs: 10 });
    expect(t).toMatchObject({ route: "card" });
  });

  it("files a card without asking when sweep.judge is off", async () => {
    const judge = fakeJudge((id) => decide(id, "sweep", "small"));
    const [t] = await triageFindings([finding("src/a.ts")], {
      ...ctx,
      settings: { ...settings, judge: false },
      judge,
    });
    expect(t).toMatchObject({ route: "card", reason: expect.stringContaining("sweep.judge is off") });
    expect(judge.asks).toEqual([]);
  });

  it("stops sweeping once the ledger fills up within one batch", async () => {
    const out = await triageFindings([finding("docs/a.md"), finding("docs/b.md")], { ...ctx, openItems: 4 });
    expect(out.map((t) => t.route)).toEqual(["sweep", "card"]);
  });
});
