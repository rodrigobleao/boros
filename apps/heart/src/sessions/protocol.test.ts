import type { ChatMessage } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  actionCards,
  dependsOnFailed,
  Finding,
  fangReportProblem,
  findingText,
  type HeadAction,
  needsTap,
  parseActions,
  parseFangReport,
  parseQuestions,
  parseReviewerQuestion,
  parseVerdict,
  parseVerification,
  resolveActionRefs,
  resolveCardRefs,
  sweepOutcomes,
  typedCommand,
  withQuestions,
} from "./protocol";

const question = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: `What about ${id}?`,
  options: [{ label: "A", detail: "the first" }, { label: "B" }],
  recommended: 1,
  reason: "It is simpler.",
  ...extra,
});
const group = (extra: Record<string, unknown> = {}) => ({
  title: "Storage",
  questions: [question("db"), question("cache", { recommended: 0 })],
  ...extra,
});
const fence = (body: string) => `Some questions.\n\n\`\`\`boros-questions\n${body}\n\`\`\``;
const block = (...groups: unknown[]) => fence(JSON.stringify({ groups }));

function errorOf(text: string): string {
  const parsed = parseQuestions(text);
  if (!parsed || !("error" in parsed)) throw new Error("expected an error");
  return parsed.error;
}

describe("boros-questions blocks", () => {
  it("reads the groups of a block without combinations", () => {
    const second = { title: "UI", questions: [question("theme")] };
    expect(parseQuestions(block(group(), second))).toStrictEqual({ groups: [group(), second] });
  });

  it.each([
    ["a list", [{ name: "Fast", answers: { db: 0 } }]],
    ["no longer valid", [{ name: "All recommended", answers: { nope: 9 } }]],
    ["not a list", "Fast"],
  ])("ignores a combinations field that is %s", (_name, combinations) => {
    expect(parseQuestions(block(group({ combinations })))).toStrictEqual({ groups: [group()] });
  });

  it("finds nothing in a message without the block", () => {
    expect(parseQuestions("Just talking.")).toBeNull();
  });

  it("reads the last block of a message", () => {
    const text = `${fence("{")}\n${block(group({ title: "Last" }))}`;
    expect(parseQuestions(text)).toMatchObject({ groups: [{ title: "Last" }] });
  });

  it("names bad JSON", () => {
    expect(errorOf(fence("{"))).toMatch(/^invalid JSON: /);
  });

  const options = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `o${i}` }));
  const questions = (n: number) => Array.from({ length: n }, (_, i) => question(`q${i}`));

  it.each([
    ["no group", block(), "groups"],
    ["a group without a title", block(group({ title: "" })), "groups.0.title"],
    ["a group without questions", block(group({ questions: [] })), "groups.0.questions"],
    ["eleven questions", block(group({ questions: questions(11) })), "groups.0.questions"],
    ["one option", block(group({ questions: [question("db", { options: options(1) })] })), "options"],
    ["five options", block(group({ questions: [question("db", { options: options(5) })] })), "options"],
    [
      "a recommended option that does not exist",
      block(group({ questions: [question("db", { recommended: 2 })] })),
      'question "db" has no option 2',
    ],
    ["a reason of two lines", block(group({ questions: [question("db", { reason: "a\nb" })] })), "reason"],
    ["a repeated question id", block(group(), group()), 'question id "db" is repeated'],
    ["an unknown field", block(group({ extra: true })), "extra"],
  ])("rejects %s", (_name, text, error) => {
    expect(errorOf(text)).toContain(error);
  });
});

describe("chat messages with questions", () => {
  const message = (text: string, role: ChatMessage["role"] = "assistant"): ChatMessage => ({
    id: "m1",
    sessionId: "s1",
    role,
    text,
    at: "2026-01-01T00:00:00.000Z",
  });

  it.each(["head", "global"] as const)("adds the groups to a %s message and keeps its text", (kind) => {
    const sent = message(block(group()));
    const shown = withQuestions(sent, kind);
    expect(shown.text).toBe(sent.text);
    expect(shown.questions).toStrictEqual([group()]);
  });

  it.each([
    ["without a block", message("hello"), "head"],
    ["with an invalid block", message(fence("{")), "head"],
    ["written by the user", message(block(group()), "user"), "head"],
    ["of a fang", message(block(group())), "fang"],
  ] as const)("leaves a message %s as it is", (_name, sent, kind) => {
    expect(withQuestions(sent, kind)).toStrictEqual(sent);
  });
});

describe("parseFangReport with report_bug", () => {
  const reportBlock = (body: Record<string, unknown>) =>
    `Found it.\n\`\`\`boros-report\n${JSON.stringify({ summary: "x", ...body })}\n\`\`\``;

  it("reads what a bug reported mid-run blocks", () => {
    const report = parseFangReport(reportBlock({ status: "report_bug", blocks: "everything", findings: [] }));
    expect(report).toMatchObject({ status: "report_bug", blocks: "everything" });
  });

  it("rejects an unknown blocks value", () => {
    expect(parseFangReport(reportBlock({ status: "report_bug", blocks: "all" }))).toBeNull();
  });
});

describe("a finding's kind (HEART-108)", () => {
  const base = {
    title: "Stale command",
    path: "docs/operations.md",
    detail: "The doc names a removed flag.",
  };

  it("reads a kind the fang gives", () => {
    expect(Finding.parse({ ...base, kind: "docs" }).kind).toBe("docs");
  });

  it("keeps a finding without a kind", () => {
    expect(Finding.parse(base).kind).toBeUndefined();
  });

  it("drops an unknown kind instead of voiding the finding", () => {
    expect(Finding.parse({ ...base, kind: "typo" })).toEqual(base);
  });
});

describe("a sweep card's item outcomes (HEART-125)", () => {
  const reportBlock = (body: Record<string, unknown>) =>
    `\`\`\`boros-report\n${JSON.stringify({ summary: "s", ...body })}\n\`\`\``;

  it("reads each item's outcome from the report", () => {
    const report = parseFangReport(
      reportBlock({
        status: "done",
        sweep: [
          { item: 1, outcome: "done" },
          { item: 2, outcome: "failed" },
        ],
      }),
    );
    expect(sweepOutcomes(report?.sweep)).toEqual([
      { item: 1, outcome: "done" },
      { item: 2, outcome: "failed" },
    ]);
  });

  it("drops an obsolete or promoted item without a reason, and keeps the others", () => {
    expect(
      sweepOutcomes([
        { item: 1, outcome: "obsolete" },
        { item: 2, outcome: "promoted", reason: " " },
        { item: 3, outcome: "obsolete", reason: "renamed already" },
        { item: "x", outcome: "done" },
      ]),
    ).toEqual([{ item: 3, outcome: "obsolete", reason: "renamed already" }]);
  });

  it("reads no outcomes from a report without a sweep list", () => {
    expect(sweepOutcomes(undefined)).toEqual([]);
  });
});

describe("close_card", () => {
  const block = (commit: string) =>
    `\`\`\`boros-action\n${JSON.stringify({ action: "close_card", card: "APP-1", commit, reason: "landed" })}\n\`\`\``;

  it("runs without the user's tap", () => {
    const { actions, errors } = parseActions(block("3854baf"));
    expect(errors).toEqual([]);
    expect(actions.map((a) => [a.action, needsTap(a)])).toEqual([["close_card", false]]);
  });

  it.each(["main", "--all", "abc"])("rejects %s as a commit", (commit) => {
    expect(parseActions(block(commit)).errors).toHaveLength(1);
  });
});

describe("card id placeholders", () => {
  const backlog = (id: string) => ({
    id,
    title: "Later",
    repo: "web",
    type: "feat",
    backlog: "near-term",
    description: "Some day",
  });
  const create = (id: string) =>
    parseActions(
      `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [backlog(id)] })}\n\`\`\``,
    );

  it("accepts a placeholder as the id of a new card", () => {
    expect(create("WEB-?1").actions).toHaveLength(1);
  });

  it("rejects a placeholder without an area", () => {
    expect(create("?1").actions).toHaveLength(0);
  });

  it("resolves dependencies and prose, leaving numbers in prose alone", () => {
    const ids = new Map([
      ["WEB-?1", "WEB-8"],
      ["WEB-2", "WEB-9"],
    ]);
    expect(
      resolveCardRefs({ dependsOn: ["WEB-?1", "WEB-2"], acceptance: ["After WEB-?1, unlike WEB-2"] }, ids),
    ).toEqual({ dependsOn: ["WEB-8", "WEB-9"], acceptance: ["After WEB-8, unlike WEB-2"] });
  });
});

describe("update_card's descriptionAppend", () => {
  const update = (changes: Record<string, unknown>) =>
    parseActions(
      `\`\`\`boros-action\n${JSON.stringify({ action: "update_card", card: "WEB-1", reason: "x", changes })}\n\`\`\``,
    );

  it("is refused together with description", () => {
    expect(update({ description: "a", descriptionAppend: "b" }).errors.join()).toContain("not both");
  });

  it("has its card placeholders resolved", () => {
    const ids = new Map([["WEB-?1", "WEB-8"]]);
    expect(resolveCardRefs({ descriptionAppend: "See WEB-?1" }, ids)).toEqual({
      descriptionAppend: "See WEB-8",
    });
  });
});

describe("update_card's modelOverride", () => {
  const update = (changes: Record<string, unknown>) =>
    parseActions(
      `\`\`\`boros-action\n${JSON.stringify({ action: "update_card", card: "WEB-1", reason: "x", changes })}\n\`\`\``,
    );

  it("takes a pin or null to remove it", () => {
    expect(update({ modelOverride: { runtime: "claude", model: "m" } }).errors).toEqual([]);
    expect(update({ modelOverride: null }).errors).toEqual([]);
  });

  it("is refused together with other changes", () => {
    expect(update({ modelOverride: null, title: "t" }).errors.join()).toContain("alone");
  });
});

describe("actions that depend on a failed one", () => {
  const failed = { changes: ["APP-77"], names: ["APP-77", "APP-31"] };
  const cancel = (card: string, reason: string) => ({ action: "cancel_card", card, reason }) as const;
  const depends = (action: ReturnType<typeof cancel>) => dependsOnFailed(action, actionCards(action), failed);

  it("holds back an action that names a card the failed one was to change", () => {
    const update: HeadAction = {
      action: "update_card",
      card: "APP-2",
      reason: "x",
      changes: { dependsOn: ["APP-77"] },
    };
    expect(dependsOnFailed(update, actionCards(update), failed)).toBe(true);
  });

  it("runs a cancel whose reason mentions a card the failed one changes, when its own card is untouched", () => {
    expect(depends(cancel("APP-2", "folded into\nAPP-77"))).toBe(false);
  });

  it("holds back the cancellation of a card the failed one names", () => {
    expect(depends(cancel("APP-31", "not wanted"))).toBe(true);
  });

  it("lets an unrelated action run, even with a longer id that starts alike", () => {
    expect(depends(cancel("APP-2", "duplicate of APP-770"))).toBe(false);
  });

  it("names placeholders like ids", () => {
    const update: HeadAction = {
      action: "update_card",
      card: "APP-2",
      reason: "x",
      changes: { dependsOn: ["APP-?1"] },
    };
    expect(actionCards(update).names).toEqual(["APP-2", "APP-?1"]);
  });

  it("writes the assigned id in a cancellation's reason", () => {
    const resolved = resolveActionRefs(cancel("APP-2", "replaced by APP-?1"), new Map([["APP-?1", "APP-9"]]));
    expect(resolved).toMatchObject({ reason: "replaced by APP-9" });
  });

  it("counts the card a command names as needed, not as changed", () => {
    const bite = { action: "run_command", command: "bite", card: "APP-77", offer: false } as const;
    expect(actionCards(bite)).toEqual({ changes: [], names: ["APP-77"] });
  });
});

describe("commands typed in a head's chat", () => {
  it.each([
    ["eat", "eat", undefined],
    [" Bask ", "bask", undefined],
    ["rattle", "rattle", undefined],
    ["resume", "resume", undefined],
    ["bite", "bite", undefined],
    ["bite APP-3", "bite", "APP-3"],
    ["bite #APP-3", "bite", "#APP-3"],
    ["lick all", "lick", "all"],
    ["lick all long-term", "lick", "all long-term"],
    ["lick stop", "lick", "stop"],
  ])("takes %j as the %s command", (text, command, arg) => {
    expect(typedCommand(text)).toEqual({ command, arg });
  });

  it.each([
    "eat funciona como?",
    "eat?",
    "eat os cards prontos, pode ser?",
    "bask is what pauses it, right?",
    "bite the login bug first",
    "bite APP-3 and APP-4",
    "rattle me the details",
    "resume the discussion we had",
    "lick all the cards about login",
    "lick APP-1",
    "pode rodar o eat?",
    "eat\nand then tell me why it stopped",
  ])("leaves %j to the head", (text) => {
    expect(typedCommand(text)).toBeNull();
  });
});

describe("run_command", () => {
  const parse = (fields: object) =>
    parseActions(`\`\`\`boros-action\n${JSON.stringify({ action: "run_command", ...fields })}\n\`\`\``);

  it.each([
    { command: "eat" },
    { command: "bite", card: "APP-1" },
    { command: "bask" },
    { command: "resume" },
    { command: "lick_all", lane: "long-term" },
  ])("runs $command without the user's tap", (fields) => {
    const { actions, errors } = parse(fields);
    expect(errors).toEqual([]);
    expect(actions.map(needsTap)).toEqual([false]);
  });

  it("waits for the user's tap when it only offers the command", () => {
    expect(parse({ command: "eat", offer: true }).actions.map(needsTap)).toEqual([true]);
  });

  it.each([
    { command: "shed" },
    { command: "eat", card: "APP-1" },
    { command: "bite", lane: "long-term" },
    { command: "eat", force: true },
  ])("rejects %o", (fields) => {
    expect(parse(fields).errors).toHaveLength(1);
  });
});

describe("retrying a card", () => {
  const retry = (extra: Record<string, unknown>) =>
    parseActions(
      `\`\`\`boros-action\n${JSON.stringify({ action: "retry_card", card: "APP-1", reason: "x", ...extra })}\n\`\`\``,
    );

  it("continues on the card's branch unless it says otherwise", () => {
    expect(retry({}).actions).toEqual([{ action: "retry_card", card: "APP-1", reason: "x" }]);
  });

  it("restarts from scratch only when asked explicitly", () => {
    expect(retry({ from: "scratch" }).actions).toEqual([
      { action: "retry_card", card: "APP-1", reason: "x", from: "scratch" },
    ]);
  });

  it("rejects any other start", () => {
    const r = retry({ from: "main" });
    expect(r.actions).toEqual([]);
    expect(r.errors).toHaveLength(1);
  });
});

describe("review verdicts (ADR 0048)", () => {
  const verdict = (body: unknown) =>
    parseVerdict(`Done.\n\`\`\`boros-verdict\n${JSON.stringify(body)}\n\`\`\``);

  it("reads a legacy finding written as a plain string as a nit", () => {
    expect(verdict({ verdict: "changes", findings: ["add a test"] })?.findings).toEqual([
      { severity: "nit", summary: "add a test" },
    ]);
  });

  it("reads severity, place, rule and evidence of an object finding", () => {
    const f = {
      severity: "pre_existing",
      file: "src/a.ts",
      line: 3,
      summary: "x leaks",
      rule: "AGENTS.md",
      evidence: "3: x",
    };
    expect(verdict({ verdict: "changes", findings: [f] })?.findings).toEqual([{ ...f, line: "3" }]);
  });

  it("reads an object finding without a severity, or with an unknown one, as blocking", () => {
    const found = verdict({
      verdict: "changes",
      findings: [{ summary: "a" }, { severity: "major", summary: "b" }],
    });
    expect(found?.findings.map((f) => f.severity)).toEqual(["blocking", "blocking"]);
  });

  it("reads a finding's class and drops an unknown one", () => {
    const found = verdict({
      verdict: "changes",
      findings: [
        { summary: "a", class: "security" },
        { summary: "b", class: "cosmetic" },
      ],
    });
    expect(found?.findings).toEqual([
      { severity: "blocking", class: "security", summary: "a" },
      { severity: "blocking", summary: "b" },
    ]);
  });

  it("drops blank evidence and rules, so they never count as evidence", () => {
    expect(
      verdict({ verdict: "changes", findings: [{ summary: "a", evidence: " ", rule: "" }] })?.findings,
    ).toEqual([{ severity: "blocking", summary: "a" }]);
  });

  it("truncates over-long evidence, summary and rule instead of rejecting the verdict", () => {
    const found = verdict({
      verdict: "changes",
      findings: [{ summary: "s".repeat(5_000), evidence: "e".repeat(10_000), rule: "r".repeat(3_000) }],
    });
    expect(found?.verdict).toBe("changes");
    const [f] = found?.findings ?? [];
    expect(f?.severity).toBe("blocking");
    expect(f?.summary.length).toBe(2_000);
    expect(f?.evidence?.length).toBe(4_000);
    expect(f?.rule?.length).toBe(1_000);
  });

  it("drops empty or unreadable findings and keeps the rest of the verdict", () => {
    const found = verdict({
      verdict: "changes",
      findings: ["", "  ", 42, null, { summary: "kept", evidence: "3: x", line: { at: 3 }, file: 7 }],
    });
    expect(found?.findings).toEqual([{ severity: "blocking", summary: "kept", evidence: "3: x" }]);
  });

  it("reads a finding's siblings and drops blank or unreadable ones", () => {
    const found = verdict({
      verdict: "changes",
      findings: [
        { summary: "a", siblings: [" src/b.ts:4 same unchecked cast ", "", 7, "src/c.ts:9"] },
        { summary: "b", siblings: "src/d.ts" },
      ],
    });
    expect(found?.findings).toEqual([
      { severity: "blocking", summary: "a", siblings: ["src/b.ts:4 same unchecked cast", "src/c.ts:9"] },
      { severity: "blocking", summary: "b" },
    ]);
  });

  it("writes a finding in one line with its place and rule", () => {
    expect(
      findingText({
        severity: "blocking",
        file: "src/a.ts",
        line: "3",
        summary: "x leaks",
        rule: "AGENTS.md",
      }),
    ).toBe("src/a.ts:3: x leaks (AGENTS.md)");
  });
});

describe("the verifier's answer", () => {
  it("reads each finding's confirmation", () => {
    const text =
      '```boros-verification\n{"findings":[{"finding":1,"confirmed":true,"why":"seen"},{"finding":2,"confirmed":false}]}\n```';
    expect(parseVerification(text)).toEqual({
      findings: [
        { finding: 1, confirmed: true, why: "seen" },
        { finding: 2, confirmed: false, why: "" },
      ],
    });
  });

  it("is null when the block is missing or malformed", () => {
    expect(parseVerification("I checked them.")).toBeNull();
    expect(parseVerification('```boros-verification\n{"findings":[{"finding":"one"}]}\n```')).toBeNull();
  });
});

describe("a fang's criteria map", () => {
  const read = (criteria: unknown) =>
    parseFangReport(
      `\`\`\`boros-report\n${JSON.stringify({ status: "done", summary: "s", criteria })}\n\`\`\``,
    );

  it("is kept as written, so a bad map never voids the report", () => {
    expect(read([{ criterion: 1, untested: "docs" }])?.criteria).toEqual([
      { criterion: 1, untested: "docs" },
    ]);
    expect(read("everything")?.status).toBe("done");
  });

  it("is absent from the report of an older brain", () => {
    expect(read(undefined)?.criteria).toBeUndefined();
  });
});

describe("operator actions (HEART-77)", () => {
  const parse = (action: Record<string, unknown>) =>
    parseActions(`\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``);

  it.each([
    { action: "eat", reason: "ready cards wait" },
    { action: "bask", project: "app", reason: "the provider is flaky" },
    { action: "resume_quota", reason: "the window reset" },
    { action: "pause_interviews", reason: "hold" },
    { action: "resume_interviews", reason: "go" },
    { action: "bite", card: "#12", reason: "it unblocks the release" },
    { action: "skip_interview", card: "APP-3", reason: "later" },
    { action: "requeue_interview", card: "web#4", reason: "now" },
  ])("reads $action", (action) => {
    expect(parse(action)).toEqual({ actions: [action], errors: [] });
  });

  it.each([
    ["without a reason", { action: "eat" }],
    ["with an empty reason", { action: "bask", reason: " " }],
    ["a bite without a card", { action: "bite", reason: "go" }],
    ["a skip naming no card reference", { action: "skip_interview", card: "next one", reason: "go" }],
    ["an unknown field", { action: "eat", reason: "go", card: "APP-1" }],
    ["a project that is no slug", { action: "eat", project: "My App", reason: "go" }],
  ])("rejects an action %s", (_, action) => {
    const { actions, errors } = parse(action);
    expect(actions).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  it("counts the card an operator action names among those it changes", () => {
    const [bite] = parse({ action: "bite", card: "APP-2", reason: "go" }).actions;
    expect(bite && actionCards(bite).changes).toEqual(["APP-2"]);
  });
});

describe("operator card actions (HEART-156)", () => {
  const parse = (action: Record<string, unknown>) =>
    parseActions(`\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``);

  it.each([
    { action: "reply_reviewer", card: "APP-1", text: "The scope is right: the card asks for it." },
    {
      action: "retry_card",
      card: "#12",
      reason: "CI was flaky",
      instruction: "rerun the replica step first",
    },
    { action: "update_card", card: "APP-2", reason: "it ships later", changes: { version: "v0.5" } },
  ])("reads $action", (action) => {
    expect(parse(action)).toEqual({ actions: [action], errors: [] });
  });

  it.each([
    ["a reply to a reviewer without text", { action: "reply_reviewer", card: "APP-1", text: "" }],
    ["a reply to a reviewer without a card", { action: "reply_reviewer", text: "yes" }],
    [
      "a retry with an empty instruction",
      { action: "retry_card", card: "APP-1", reason: "go", instruction: " " },
    ],
    [
      "a version of two words",
      { action: "update_card", card: "APP-1", reason: "r", changes: { version: "v 1" } },
    ],
  ])("rejects %s", (_, action) => {
    const { actions, errors } = parse(action);
    expect(actions).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  it("needs no tap to answer a reviewer", () => {
    const [reply] = parse({ action: "reply_reviewer", card: "APP-1", text: "yes" }).actions;
    expect(reply && needsTap(reply)).toBe(false);
  });
});

describe("a reviewer's question (HEART-156)", () => {
  const asked = (question: unknown) =>
    `I need to know one thing.\n\`\`\`boros-question\n${JSON.stringify({ question })}\n\`\`\``;

  it("reads the question a reviewer asked instead of its verdict", () => {
    expect(parseReviewerQuestion(asked("Is the new flag in scope?"))).toBe("Is the new flag in scope?");
  });

  it("reads no question when the reviewer gave its verdict", () => {
    const text = `${asked("Is it?")}\n\`\`\`boros-verdict\n{"verdict":"approve","findings":[]}\n\`\`\``;
    expect(parseReviewerQuestion(text)).toBeNull();
  });

  it("reads no question from an empty or missing block", () => {
    expect(parseReviewerQuestion(asked(" "))).toBeNull();
    expect(parseReviewerQuestion("No block at all.")).toBeNull();
  });
});

describe("the analyze head action (HEART-83)", () => {
  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

  it("reads an analysis of a type, in a project's chat or named from a global one", () => {
    expect(parseActions(block({ action: "analyze", type: "backlog" })).actions).toEqual([
      { action: "analyze", type: "backlog" },
    ]);
    expect(
      parseActions(block({ action: "analyze", type: "incidents", project: "app" })).actions,
    ).toHaveLength(1);
  });

  it("rejects a type that is not a slug and unknown fields", () => {
    expect(parseActions(block({ action: "analyze", type: "Back Log" })).actions).toEqual([]);
    expect(parseActions(block({ action: "analyze", type: "backlog", apply: true })).actions).toEqual([]);
  });
});

describe("a fang's scope request in its report (boros#1452)", () => {
  const reportText = (body: Record<string, unknown>) =>
    `Done.\n\`\`\`boros-report\n${JSON.stringify({ summary: "s", ...body })}\n\`\`\``;

  it("reads a scope request with more than 10 paths instead of voiding the report", () => {
    const scope = Array.from({ length: 14 }, (_, i) => `src/f${i}.ts`);
    const text = reportText({ status: "needs_decision", question: "May I?", scope });
    expect(parseFangReport(text)?.scope).toEqual(scope);
    expect(fangReportProblem(text)).toBeNull();
  });

  it("says why a boros-report block is invalid", () => {
    const text = reportText({ status: "needs_decision", scope: "src/a.ts" });
    expect(parseFangReport(text)).toBeNull();
    expect(fangReportProblem(text)).toContain("scope");
  });

  it("says a boros-report block that is not JSON is not valid JSON", () => {
    expect(fangReportProblem("```boros-report\n{status: done}\n```")).toContain("not valid JSON");
  });

  it("has no problem to tell when the text has no boros-report block", () => {
    expect(fangReportProblem("Still working.")).toBeNull();
  });
});
