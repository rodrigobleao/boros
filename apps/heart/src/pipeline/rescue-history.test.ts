import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { DecisionLedger } from "../decisions/ledger";
import { rescueHistoryTools } from "../inspector/registry";
import type { InspectorTool } from "../inspector/types";
import { rescueBrief } from "./rescue-brief";
import {
  briefSections,
  failedTurns,
  forgetRetrievals,
  historyRetrievals,
  unresolvedFindings,
} from "./rescue-history";
import { ReviewLedger } from "./review";

const SCOPE = { project: "app", card: "APP-1" };
const TOKEN = `ghp_${"a1B2".repeat(9)}`;

function session(db: Db, id: string, card: string, kind: string, at: string, project = "app") {
  db.run(
    `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, cost_usd, started_at)
     VALUES (?, ?, ?, 'ended', 't', ?, 'fake', 'standard', ?, 0, ?)`,
    id,
    project,
    kind,
    card,
    kind === "chew" ? "review" : "implement",
    at,
  );
}

let sent = 0;
function message(db: Db, sessionId: string, role: string, text: string) {
  sent++;
  db.run(
    "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, ?, ?, ?, ?)",
    `m-${sent}`,
    sessionId,
    role,
    text,
    new Date(Date.parse("2026-12-08T10:00:00.000Z") + sent).toISOString(),
  );
}

function attempt(db: Db, card: string, outcome: string | null, reason: string | null) {
  db.run(
    "INSERT INTO card_attempts (project, card_id, started_at, ended_at, outcome, reason) VALUES ('app', ?, ?, ?, ?, ?)",
    card,
    "2026-12-08T09:00:00.000Z",
    outcome ? "2026-12-08T09:30:00.000Z" : null,
    outcome,
    reason,
  );
}

const verdict = (summary: string) =>
  `\`\`\`boros-verdict\n${JSON.stringify({ verdict: "changes", findings: [{ severity: "blocking", file: "src/a.ts", summary, evidence: "src/a.ts:1" }] })}\n\`\`\``;

const report = (summary: string, decisions: string[]) =>
  `\`\`\`boros-report\n${JSON.stringify({ status: "done", summary, decisions })}\n\`\`\``;

/** A card with two runs behind it, a decision, tracked findings, CI evidence, and a neighbour card with its own. */
function history(): { db: Db; tool: InspectorTool } {
  const db = new Db(":memory:");
  attempt(db, "APP-1", "crash", "The run ended with an error: git push was refused.");
  attempt(db, "APP-1", null, null);
  attempt(db, "APP-2", "blocked", "the neighbour's own stop");
  session(db, "fang-1", "APP-1", "fang", "2026-12-08T09:00:00.000Z");
  message(db, "fang-1", "system", "Implement the card.");
  message(db, "fang-1", "assistant", `I pushed with token ${TOKEN}.`);
  message(
    db,
    "fang-1",
    "assistant",
    report("moved the parser into src/a.ts", ["sync parse — the callers are sync"]),
  );
  session(db, "chew-1", "APP-1", "chew", "2026-12-08T09:10:00.000Z");
  message(db, "chew-1", "system", "Review the pull request.");
  message(db, "chew-1", "system", "error: the runtime closed the stream");
  message(db, "chew-1", "system", "Review the pull request.");
  message(db, "chew-1", "assistant", verdict("the parser drops the last line"));
  session(db, "fang-2", "APP-2", "fang", "2026-12-08T09:20:00.000Z");
  message(db, "fang-2", "assistant", "the neighbour's own transcript");
  new DecisionLedger(db, () => new Date("2026-12-08T09:05:00.000Z")).record({
    project: "app",
    card: "APP-1",
    kind: "parser",
    question: "Which parser reads the feed?",
    options: ["sax", "dom"],
    choice: "sax",
    rationale: "the feed does not fit in memory",
    sources: [],
    confidence: "high",
    reversalCost: "low",
    door: "two-way",
    status: "provisional",
    origin: "judge",
  });
  const ledger = new ReviewLedger(db);
  ledger.save({ project: "app", card: "APP-1", pr: 7 }, [
    {
      id: 1,
      state: "open",
      summary: "the parser drops the last line",
      file: "src/a.ts",
      evidence: "src/a.ts:1 stops at length - 1",
      openedRound: 1,
      updatedRound: 1,
    },
    { id: 2, state: "resolved", summary: "a typo", openedRound: 1, updatedRound: 2 },
    {
      id: 3,
      state: "disputed",
      summary: "the cache is unbounded",
      why: "the verifier did not confirm it: the cache is cleared per request",
      openedRound: 2,
      updatedRound: 2,
    },
  ]);
  ledger.save({ project: "app", card: "APP-2", pr: 8 }, [
    { id: 1, state: "open", summary: "the neighbour's finding", openedRound: 1, updatedRound: 1 },
  ]);
  db.kvSet("ci-log:app/APP-1", `### Failing CI log\n\nlint failed in src/a.ts\n${"log line\n".repeat(600)}`);
  db.kvSet(
    "retry:app/APP-1",
    JSON.stringify({ reason: "retry", blocked: "CI kept failing on lint.", found: true }),
  );
  db.run(
    `INSERT INTO events (at, project, card, kind, actor, data)
     VALUES ('2026-12-08T09:00:00.000Z', 'app', 'APP-1', 'card.status_changed', 'heart', '{"from":"ready","to":"in_progress"}')`,
  );
  db.run(
    `INSERT INTO events (at, project, card, kind, actor, data)
     VALUES ('2026-12-08T09:00:00.000Z', 'app', 'APP-2', 'card.merged', 'heart', '{"pr":8}')`,
  );
  const tool = rescueHistoryTools({ db, project: "app" }, "APP-1")[0];
  if (!tool) throw new Error("no history tool");
  return { db, tool };
}

const NEXT =
  /\n\n\[Characters \d+–\d+ of \d+\. Call again with the same input and cursor "(\d+)" for the next page\.\]$/;

/** Every page of a call, from its cursor on, joined: what the tool returns for it in all. */
async function readAll(tool: InspectorTool, call: { section: string; session?: string; cursor?: string }) {
  let text = "";
  let cursor = call.cursor;
  for (let pages = 0; pages < 50; pages++) {
    const answer = await tool.handler({ ...call, ...(cursor === undefined ? {} : { cursor }) });
    const more = NEXT.exec(answer);
    if (!more) return text + answer;
    text += answer.slice(0, more.index);
    cursor = more[1];
  }
  throw new Error("the pages never ended");
}

describe("the rescue round's history tool", () => {
  it("returns the pages of its own card's history: sessions, messages, reviews, CI and events", async () => {
    const { db, tool } = history();
    expect(await tool.handler({ section: "sessions" })).toContain("fang-1 fang");
    expect(await tool.handler({ section: "sessions" })).toContain("chew-1 chew");
    expect(await tool.handler({ section: "messages", session: "chew-1" })).toContain(
      "error: the runtime closed the stream",
    );
    expect(await tool.handler({ section: "reviews" })).toContain("src/a.ts:1 stops at length - 1");
    expect(await tool.handler({ section: "events" })).toContain("card.status_changed");
    // A long section comes in pages: the first names the cursor of the next, and together they are the whole text.
    for (let i = 0; i < 400; i++) message(db, "fang-1", "assistant", `line ${i} ${"x".repeat(100)}`);
    const first = await tool.handler({ section: "messages", session: "fang-1" });
    const next = NEXT.exec(first)?.[1];
    expect(next).toBeDefined();
    expect(first).not.toContain("line 399");
    const second = await tool.handler({ section: "messages", session: "fang-1", cursor: next });
    expect(second.startsWith(first.slice(0, 40))).toBe(false);
    expect(await readAll(tool, { section: "messages", session: "fang-1", cursor: next })).toContain(
      "line 399",
    );
    expect(await readAll(tool, { section: "ci" })).toContain("lint failed in src/a.ts");
  });

  it("refuses another card's history", async () => {
    const { tool } = history();
    const named = await tool.handler({ section: "attempts", card: "APP-2" });
    expect(named).toMatch(/^Refused: .*card APP-1 only/);
    expect(named).not.toContain("the neighbour's own stop");
    const bySession = await tool.handler({ section: "messages", session: "fang-2" });
    expect(bySession).toMatch(/^Refused: session fang-2 is not a session of card APP-1/);
    expect(bySession).not.toContain("the neighbour's own transcript");
    // Its own sections never hold the neighbour's records.
    for (const section of ["attempts", "reviews", "events", "sessions"]) {
      const own = await readAll(tool, { section });
      expect(own).not.toContain("neighbour");
      expect(own).not.toContain("fang-2");
      expect(own).not.toContain('"pr":8');
    }
  });

  it("refuses data the rescue role is not authorized to read", async () => {
    const { tool } = history();
    for (const section of ["logs", "notifications", "settings", "kv"])
      expect(await tool.handler({ section })).toMatch(
        new RegExp(`^Refused: the rescue role may not read "${section}"`),
      );
  });

  it("masks a secret in what it returns", async () => {
    const { tool } = history();
    const messages = await tool.handler({ section: "messages", session: "fang-1" });
    expect(messages).toContain("I pushed with token [REDACTED GITHUB TOKEN].");
    expect(messages).not.toContain(TOKEN);
  });

  it("counts the reads it answered, never the ones it refused", async () => {
    forgetRetrievals(SCOPE);
    expect(historyRetrievals(SCOPE)).toBeNull();
    const { tool } = history();
    expect(historyRetrievals(SCOPE)).toBe(0);
    await tool.handler({ section: "sessions" });
    await tool.handler({ section: "ci" });
    await tool.handler({ section: "logs" });
    await tool.handler({ section: "attempts", card: "APP-2" });
    expect(historyRetrievals(SCOPE)).toBe(2);
  });

  it("reads the records kept under the id the card had before", async () => {
    const { db, tool } = history();
    db.run("INSERT INTO card_aliases (project, alias, id) VALUES ('app', 'OLD-1', 'APP-1')");
    attempt(db, "OLD-1", "blocked", "stopped under its old id");
    expect(await tool.handler({ section: "attempts" })).toContain("stopped under its old id");
    expect(await tool.handler({ section: "attempts", card: "OLD-1" })).toContain("stopped under its old id");
  });
});

describe("the rescue brief's sections, from the card's recorded history", () => {
  it("gives each recorded decision with its rationale", () => {
    const { db } = history();
    const brief = rescueBrief({
      card: "## Card APP-1",
      where: "On the branch.",
      branch: "feat/x",
      pr: 7,
      head: "abc1234",
      rounds: [],
      unresolved: unresolvedFindings(db, SCOPE),
      sections: briefSections(db, SCOPE),
    });
    expect(brief).toContain("D-1 (by judge, provisional): Which parser reads the feed? → sax");
    expect(brief).toContain("Why: the feed does not fit in memory");
    // A fang's report carries its own decisions, and a disputed finding the reason it is disputed.
    expect(brief).toContain("Decisions: sync parse — the callers are sync");
    expect(brief).toContain("Why: the verifier did not confirm it: the cache is cleared per request");
  });

  it("lists every failed attempt with its outcome and the recorded reason it failed", () => {
    const { db } = history();
    const attempts = briefSections(db, SCOPE).find((s) => s.key === "attempts")?.body ?? "";
    expect(attempts).toContain(
      "1. Card run started 2026-12-08T09:00:00.000Z: crash. The run ended with an error: git push was refused.",
    );
    expect(attempts).toContain("2. Card run started 2026-12-08T09:00:00.000Z: unfinished");
    expect(attempts).toContain("Fang session (implement) fang-1");
    expect(attempts).toContain("reported done: moved the parser into src/a.ts");
    expect(attempts).toContain("Review session (review) chew-1");
    expect(attempts).toContain("requested changes (1 finding)");
    // The review turn the runtime failed inside the run, and the reason recorded for it.
    expect(attempts).toContain(
      "a turn failed and its message was sent again: error: the runtime closed the stream",
    );
  });

  it("says a retried turn failed even when the runtime's error text was not recorded", () => {
    expect(
      failedTurns([
        { role: "system", text: "Review it.", at: "1" },
        { role: "system", text: "Review it.", at: "2" },
        { role: "assistant", text: "ok", at: "3" },
      ]),
    ).toEqual(["a turn failed and its message was sent again: the runtime's error text was not recorded"]);
  });

  it("keeps a finding left open by an earlier run, and leaves a resolved one out", () => {
    const { db } = history();
    const open = unresolvedFindings(db, SCOPE);
    expect(open).toHaveLength(2);
    expect(open[0]).toContain("the parser drops the last line [F1]");
    expect(open[0]).toContain("Evidence: src/a.ts:1 stops at length - 1");
    expect(open[1]).toContain("the cache is unbounded [F3]");
    expect(open.join("\n")).not.toContain("a typo");
  });

  it("replaces what a cut brief omits by tool calls that return exactly the omitted text", async () => {
    const { db, tool } = history();
    const sections = briefSections(db, SCOPE);
    expect(sections.map((s) => s.key)).toEqual(["decisions", "attempts", "blocked", "ci"]);
    const facts = {
      card: "## Card APP-1\n- Write scope: src/a.ts\n### Acceptance criteria\n- Given a, then b",
      where: "On the branch.",
      branch: "feat/x",
      pr: 7,
      head: "abc1234",
      rounds: [],
      unresolved: unresolvedFindings(db, SCOPE),
    };
    // Room for the decisions and the start of the attempts: the rest of them and the CI log go.
    const limit = rescueBrief({ ...facts, sections: [] }).length + (sections[0]?.body.length ?? 0) + 900;
    const brief = rescueBrief({ ...facts, sections, limit });
    expect(brief.length).toBeLessThanOrEqual(limit);
    const calls = [...brief.matchAll(/rescue_history (\{[^}]*\})/g)].map(
      (m) => JSON.parse(m[1] ?? "") as { section: string; cursor: string },
    );
    // Something was cut part-way and something left out whole.
    // (The stop reason is shorter than a reference to it, so it stays.)
    expect(calls.map((c) => c.section)).toEqual(["attempts", "ci"]);
    expect(calls[0]?.cursor).not.toBe("0");
    expect(calls[1]?.cursor).toBe("0");
    for (const call of calls) {
      const body = sections.find((s) => s.key === call.section)?.body ?? "";
      const kept = body.slice(0, Number(call.cursor));
      expect(body.length).toBeGreaterThan(kept.length);
      expect(brief).toContain(kept);
      expect(kept + (await readAll(tool, call))).toBe(body);
    }
    for (const fact of [
      "`feat/x`",
      "#7",
      "`abc1234`",
      "- Write scope: src/a.ts",
      "- Given a, then b",
      "[F1]",
      "[F3]",
    ])
      expect(brief).toContain(fact);
  });
});
