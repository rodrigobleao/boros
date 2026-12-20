import { join } from "node:path";
import { type Card, CardStatus, type QueueEntryView } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import { Heart } from "../heart";
import { borosPaths } from "../paths";
import { approvalWaitReason } from "../pipeline/runner/queueing";
import { QueueStore } from "../queue/store";
import { FakeAdapter } from "../runtimes/fake";
import { irreversibleReason } from "../scheduler/risk";
import { SettingsStore } from "../settings/store";
import { PAGE_CHARS } from "./page";
import type { MachineProbe } from "./probe";
import { inspectorToolNames, inspectorTools } from "./registry";
import type { InspectorTool } from "./types";

const brain = join(import.meta.dirname, "../../../../brain");

let heart: Heart | null = null;
afterEach(() => heart?.stop());

function setup(load: { cpu?: number; memory?: number; rateLimitedRecently?: boolean } = {}) {
  const root = tempDir("inspector");
  const paths = borosPaths({
    BOROS_HOME: join(root, "home"),
    BOROS_DEV_ROOT: join(root, "Dev"),
    BOROS_SETTINGS_DIR: join(root, "Dev/boros-settings"),
    BOROS_REPO_DIR: join(import.meta.dirname, "../../../.."),
    BOROS_PREY_DIR: join(import.meta.dirname, "../../test/fixtures/prey"),
    BOROS_CONFIG: join(root, "config.yaml"),
  });
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(paths.settingsRepo, "settings.yaml"),
    changelogFile: join(paths.settingsRepo, "changelog.jsonl"),
  });
  const db = new Db(":memory:");
  const backend = new MemoryBackend();
  heart = new Heart({
    paths,
    db,
    settings,
    backend,
    adapters: { fake: new FakeAdapter() },
    update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
    agentTempDirs: [],
    now: () => new Date("2026-12-09T12:00:00Z"),
    // The machine's load is given, so no test reads the real machine.
    signals: () => ({ cpu: 0, memory: 0, rateLimitedRecently: false, mergeQueue: 0, ...load }),
  });
  return { heart, db, backend, settings };
}

function card(id: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    title: `Card ${id}`,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 1000,
    acceptance: ["it works"],
    createdAt: "2026-12-01T00:00:00Z",
    references: [],
    ...extra,
  };
}

const TOKEN = `ghp_${"a1B2".repeat(9)}`;

/** A state with something for every tool to read: cards, sessions and their messages, notifications, a digest. */
function seed(db: Db): void {
  const cache = (c: Card, updatedAt: string) =>
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      c.project,
      c.id,
      c.status,
      c.risk,
      JSON.stringify(c),
      updatedAt,
    );
  cache(
    card("APP-1", {
      status: "in_progress",
      dependsOn: ["APP-2"],
      consumes: ["api"],
      produces: ["ui"],
      writeScope: ["src/a/**"],
    }),
    "2026-12-08T10:00:00.000Z",
  );
  cache(
    card("APP-2", { status: "backlog", backlog: "near-term", type: "fix", priorityCritical: true }),
    "2026-12-02T10:00:00.000Z",
  );
  cache(card("OTH-1", { project: "other" }), "2026-12-08T10:00:00.000Z");
  db.run(
    "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-1', '[\"web:src/a/**\"]', '2026-12-08T10:00:00Z')",
  );
  db.kvSet("branch:app/APP-1", "feat/APP-1-card-app-1");
  db.kvSet(
    "pr:app/APP-1",
    JSON.stringify({ branch: "feat/APP-1-card-app-1", number: 7, url: "https://x/7" }),
  );
  const session = (id: string, project: string, kind: string, cardId: string | null, at: string) =>
    db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, cost_usd, started_at)
       VALUES (?, ?, ?, 'ended', 't', ?, 'fake', 'standard', 'fang', 0.5, ?)`,
      id,
      project,
      kind,
      cardId,
      at,
    );
  session("s-fang-1", "app", "fang", "APP-1", "2026-12-08T10:00:00Z");
  session("s-chew-1", "app", "chew", "APP-1", "2026-12-08T11:00:00Z");
  session("s-fang-2", "app", "fang", "APP-1", "2026-12-08T12:00:00Z");
  session("s-other", "other", "fang", "OTH-1", "2026-12-08T12:00:00Z");
  db.run(
    `INSERT INTO runs (id, session_id, project, card_id, runtime, model, cost_usd, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, duration_ms, brain_version, started_at, ended_at)
     VALUES ('r1', 's-fang-1', 'app', 'APP-1', 'fake', 'fake-model', 0.5, 1000, 200, 0, 0, 5, 'v', '2026-12-08T10:00:00Z', '2026-12-08T10:00:01Z')`,
  );
  const message = (id: string, sessionId: string, role: string, text: string, at: string) =>
    db.run(
      "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, ?, ?, ?, ?)",
      id,
      sessionId,
      role,
      text,
      at,
    );
  message("m1", "s-fang-1", "user", "Implement APP-1", "2026-12-08T10:00:01Z");
  message("m2", "s-fang-1", "tool", 'Bash {"command":"pnpm test"}', "2026-12-08T10:00:02Z");
  message("m3", "s-fang-1", "assistant", `I used the token ${TOKEN} to push`, "2026-12-08T10:00:03Z");
  message("m4", "s-other", "assistant", "other project's work", "2026-12-08T12:00:01Z");
  const notification = (id: string, event: string, title: string, at: string) =>
    db.run(
      "INSERT INTO notifications (id, event, level, period, title, body, url, pushed, read, at) VALUES (?, ?, 'active', 'day', ?, 'body', NULL, 1, 0, ?)",
      id,
      event,
      title,
      at,
    );
  notification("n1", "card.blocked", "APP-1 is blocked", "2026-12-08T09:00:00Z");
  notification("n2", "card.merged", "APP-3 merged", "2026-12-08T13:00:00Z");
  notification("n3", "card.blocked", "APP-4 is blocked", "2026-11-01T13:00:00Z");
  db.run(
    "INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES ('app', 'stuck', 'APP-1', 'APP-1', 'APP-1 stuck', 'waiting', '2026-12-08T11:00:00Z')",
  );
}

function tool(tools: InspectorTool[], name: string): InspectorTool {
  const found = tools.find((t) => t.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
}

/** Every table's rows, to tell whether anything was written. */
function dump(db: Db): string {
  const tables = db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  );
  return JSON.stringify(tables.map((t) => [t.name, db.all(`SELECT * FROM "${t.name}" ORDER BY rowid`)]));
}

describe("inspector tools", () => {
  it("lists cards by status, lane, type, priority and last change", async () => {
    const { heart, db } = setup();
    seed(db);
    const cards = tool(heart.inspectorTools("app"), "inspect_cards");
    expect(await cards.handler({})).toContain("2 card(s)");
    expect(await cards.handler({ status: "in_progress" })).toMatch(/1 card\(s\):\napp\/APP-1 /);
    const backlog = await cards.handler({ lane: "near-term", type: "fix", priority: "critical" });
    expect(backlog).toContain("app/APP-2");
    expect(backlog).not.toContain("APP-1");
    expect(await cards.handler({ updatedSince: "2026-12-05T00:00:00Z" })).not.toContain("APP-2");
    expect(await cards.handler({ status: "nonsense" })).toMatch(/^Invalid input for inspect_cards: status/);
  });

  it("keeps a project's session to its own project, and lets a global one read every project", async () => {
    const { heart, db } = setup();
    seed(db);
    expect(await tool(heart.inspectorTools("app"), "inspect_cards").handler({ project: "other" })).toMatch(
      /cannot inspect project "other"/,
    );
    expect(await tool(heart.inspectorTools(null), "inspect_cards").handler({})).toContain("other/OTH-1");
    expect(
      await tool(heart.inspectorTools("app"), "inspect_session_messages").handler({ sessionId: "s-other" }),
    ).toBe("No session s-other that this session can read.");
  });

  it("shows one card with its scope, dependencies, contracts, lease, branch, pull request and attempts", async () => {
    const { heart, db } = setup();
    seed(db);
    const out = await tool(heart.inspectorTools("app"), "inspect_card").handler({ id: "APP-1" });
    const shown = JSON.parse(out);
    expect(shown).toMatchObject({
      id: "APP-1",
      writeScope: ["src/a/**"],
      dependsOn: ["APP-2"],
      contracts: { consumes: ["api"], produces: ["ui"] },
      lease: { scopes: '["web:src/a/**"]', since: "2026-12-08T10:00:00Z" },
      branch: "feat/APP-1-card-app-1",
      pullRequest: { number: 7, url: "https://x/7" },
      attempts: 2,
    });
  });

  it("names the id of a card it does not know", async () => {
    const { heart, db } = setup();
    seed(db);
    expect(await tool(heart.inspectorTools("app"), "inspect_card").handler({ id: "APP-99" })).toBe(
      "No card APP-99 in project app in boros's card cache.",
    );
  });

  it("reads a session's messages in order, tool calls included, masked, with a text filter", async () => {
    const { heart, db } = setup();
    seed(db);
    const read = tool(heart.inspectorTools("app"), "inspect_session_messages");
    const out = await read.handler({ sessionId: "s-fang-1" });
    const lines = out.split("\n");
    expect(lines[1]).toBe("[2026-12-08T10:00:01Z] user: Implement APP-1");
    expect(lines[2]).toBe('[2026-12-08T10:00:02Z] tool Bash: {"command":"pnpm test"}');
    expect(lines[3]).toContain("[REDACTED GITHUB TOKEN]");
    expect(out).not.toContain(TOKEN);
    const filtered = await read.handler({ sessionId: "s-fang-1", contains: "PNPM" });
    expect(filtered).toContain("1 message(s)");
    expect(filtered).toContain("tool Bash");
  });

  it("shows a card's history with two attempts, a long review finding and a block, in full", async () => {
    const { heart, db } = setup();
    seed(db);
    const move = (from: CardStatus | null, to: CardStatus) =>
      heart.events.append({
        kind: "card.status_changed",
        project: "app",
        card: "APP-1",
        actor: "heart",
        data: { from, to },
      });
    move(null, "ready");
    move("ready", "in_progress");
    move("in_progress", "blocked");
    const longReason = `the merge was refused: ${"conflict in a.ts; ".repeat(60)}end-of-reason`;
    db.run(
      `INSERT INTO card_stops (project, card_id, cause, reason, attempt, stopped_at, plan, due_at)
       VALUES ('app', 'APP-1', 'crash', ?, 1, '2026-12-08T11:00:00.000Z', 'retry', '2026-12-08T12:00:00.000Z')`,
      longReason,
    );
    const longFinding = `${"The retry loop never stops. ".repeat(40)}end-of-finding`;
    db.run(
      `INSERT INTO review_findings (project, card, pr, id, state, file, line, summary, rule, evidence, why, opened_round, updated_round)
       VALUES ('app', 'APP-1', 7, 3, 'open', 'a.ts', '3', ?, 'r1', 'the proof', NULL, 1, 2)`,
      longFinding,
    );
    db.kvSet("finding-of:app/APP-2", "APP-1");
    const out = await tool(heart.inspectorTools("app"), "inspect_card_history").handler({ id: "APP-1" });
    // The two fang sessions of the seed are two attempts; the status events add the attempt that blocked.
    expect(out).toMatch(/running started=2026-12-08T12:00:00Z .* sessions=s-fang-2/);
    expect(out).toMatch(/running started=2026-12-08T10:00:00Z .* sessions=s-fang-1/);
    expect(out).toMatch(/blocked started=2026-12-09T12:00:00.000Z/);
    expect(out).toContain("Phases (");
    expect(out).toMatch(/ready -> in_progress cause=heart/);
    expect(out).toMatch(/in_progress -> blocked cause=heart/);
    expect(out).toContain("cause=crash");
    expect(out).toContain(longReason);
    expect(out).toContain(longFinding);
    expect(out).toContain("PR #7 F3 [open] a.ts:3");
    expect(out).toContain("card APP-2");
    expect(await tool(heart.inspectorTools("app"), "inspect_card_history").handler({ id: "APP-404" })).toBe(
      "No history for card APP-404 in project app.",
    );
    expect(
      await tool(heart.inspectorTools("app"), "inspect_card_history").handler({
        id: "OTH-1",
        project: "other",
      }),
    ).toMatch(/cannot inspect project "other"/);
  });

  it("pages and masks a card's history", async () => {
    const { heart, db } = setup();
    seed(db);
    db.run(
      `INSERT INTO card_stops (project, card_id, cause, reason, attempt, stopped_at, plan)
       VALUES ('app', 'APP-1', 'crash', ?, 1, '2026-12-08T11:00:00.000Z', 'digest')`,
      `token ${TOKEN} ${"x".repeat(PAGE_CHARS * 2)}`,
    );
    const history = tool(heart.inspectorTools("app"), "inspect_card_history");
    const first = await history.handler({ id: "APP-1" });
    expect(first).not.toContain(TOKEN);
    expect(first).toContain("[REDACTED GITHUB TOKEN]");
    expect(first).toMatch(/Call again with the same input and cursor "\d+"/);
    const cursor = /cursor "(\d+)"/.exec(first)?.[1];
    expect(await history.handler({ id: "APP-1", cursor })).toContain("x");
  });

  it("lists a card's sessions with kind, runtime, model, state, times and tokens", async () => {
    const { heart, db } = setup();
    seed(db);
    const out = await tool(heart.inspectorTools("app"), "inspect_card_sessions").handler({ cardId: "APP-1" });
    const lines = out.split("\n");
    expect(lines[0]).toBe("3 session(s) of card APP-1:");
    expect(lines[1]).toMatch(
      /^s-fang-1 kind=fang runtime=fake model=fake-model state=ended started=2026-12-08T10:00:00Z ended=- tokens=1200 /,
    );
    expect(lines[2]).toMatch(/^s-chew-1 kind=chew /);
  });

  it("shows the average fixed prefix per role, the first call's input tokens and the top parts", async () => {
    const { heart } = setup();
    const sizes = heart.sessions.promptSizes;
    sizes.record({ id: "p1", project: "app", kind: "chew", role: "chew" }, [
      { kind: "boros", part: "You are a boros chew", tokens: 2000 },
      { kind: "rules", part: "AGENTS.md", tokens: 6000 },
      { kind: "tools", part: "inspector tool definitions", tokens: 1000 },
    ]);
    sizes.firstCall("p1", 15_000);
    sizes.record({ id: "p2", project: "other", kind: "fang", role: "fang" }, [
      { kind: "rules", part: "AGENTS.md", tokens: 500 },
    ]);
    const out = await tool(heart.inspectorTools("app"), "inspect_prompt_sizes").handler({});
    expect(out).toBe(
      [
        "Fixed prompt by role, last 7 day(s):",
        "- chew: ~9000 tokens over 1 session(s), first call 15000 input tokens; top: AGENTS.md (rules) ~6000, You are a boros chew (boros) ~2000, inspector tool definitions (tools) ~1000",
      ].join("\n"),
    );
    expect(await tool(heart.inspectorTools(null), "inspect_prompt_sizes").handler({})).toContain(
      "- fang: ~500 tokens",
    );
  });

  it("lists notifications and digest entries since a time, newest first, by event or card", async () => {
    const { heart, db } = setup();
    seed(db);
    const notes = tool(heart.inspectorTools("app"), "inspect_notifications");
    const all = (await notes.handler({ since: "2026-12-01T00:00:00Z" })).split("\n");
    expect(all[0]).toBe("3 entr(ies) since 2026-12-01T00:00:00.000Z, newest first:");
    expect(all[1]).toContain("APP-3 merged");
    expect(all[2]).toContain("digest app stuck APP-1");
    expect(all[3]).toContain("APP-1 is blocked");
    const blocked = await notes.handler({ since: "2026-10-01T00:00:00Z", event: "card.blocked" });
    expect(blocked).toContain("APP-4 is blocked");
    expect(blocked).not.toContain("merged");
    const aboutCard = await notes.handler({ since: "2026-12-01T00:00:00Z", card: "APP-1" });
    expect(aboutCard).toContain("APP-1 is blocked");
    expect(aboutCard).toContain("APP-1 stuck");
    expect(aboutCard).not.toContain("APP-3");
    expect(await notes.handler({ since: "yesterday" })).toMatch(/is not a time/);
  });

  it("pages an answer longer than a page, each page at most a page long, with a cursor to the next", async () => {
    const { heart, db } = setup();
    seed(db);
    for (let i = 0; i < 400; i++)
      db.run(
        "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, 's-fang-2', 'assistant', ?, ?)",
        `long-${i}`,
        `${i} ${"x".repeat(200)} ${TOKEN}`,
        `2026-12-08T12:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
      );
    const read = tool(heart.inspectorTools("app"), "inspect_session_messages");
    let cursor: string | undefined;
    const pages: string[] = [];
    for (;;) {
      const out = await read.handler({ sessionId: "s-fang-2", ...(cursor ? { cursor } : {}) });
      expect(out.length).toBeLessThanOrEqual(PAGE_CHARS);
      expect(out).not.toContain(TOKEN);
      const next = /cursor "(\d+)" for the next page/.exec(out)?.[1];
      pages.push(next ? out.slice(0, out.lastIndexOf("\n\n[Characters")) : out);
      if (!next) break;
      cursor = next;
    }
    expect(pages.length).toBeGreaterThan(1);
    const whole = pages.join("");
    expect(whole).toContain("[2026-12-08T12:00:00Z] assistant: 0 ");
    expect(whole).toContain("assistant: 399 ");
    expect(await read.handler({ sessionId: "s-fang-2", cursor: "99999999" })).toMatch(/^Unknown cursor/);
  });

  it("writes nothing: the database and the card backend are unchanged after every tool runs", async () => {
    const { heart, db, backend } = setup();
    seed(db);
    const project = {
      slug: "app",
      name: "App",
      repos: [{ name: "web", path: "/nowhere", github: "me/app" }],
    };
    await backend.createCard(project, card("APP-1"));
    const before = { db: dump(db), backend: JSON.stringify([...backend.cards], null, 0) };
    const inputs: Record<string, unknown[]> = {
      inspect_cards: [{}, { status: CardStatus.options[0] }, { updatedSince: "2026-01-01T00:00:00Z" }],
      inspect_card: [{ id: "APP-1" }, { id: "APP-99" }],
      inspect_session_messages: [{ sessionId: "s-fang-1" }, { sessionId: "nope" }],
      inspect_card_history: [{ id: "APP-1" }, { id: "APP-99" }],
      inspect_card_sessions: [{ cardId: "APP-1" }],
      inspect_prompt_sizes: [{}, { project: "app", days: 30 }],
      inspect_notifications: [{ since: "2026-01-01T00:00:00Z" }, { since: "2026-01-01", card: "APP-1" }],
      inspect_scheduler: [{}],
      inspect_interviews: [{}],
      inspect_merge_queue: [{}],
      inspect_eat: [{}],
      inspect_economy: [{}, { project: "app" }],
      inspect_machine: [{}],
      inspect_heart: [{}],
      inspect_logs: [{}, { log: "error", lines: 5, contains: "x" }],
      inspect_ci: [{ target: "card", card: "APP-1" }, { target: "pr", pr: 7 }, { target: "default" }],
    };
    expect(Object.keys(inputs).sort()).toEqual(inspectorToolNames().sort());
    // The machine is faked: these tools would otherwise read this Mac's disk, git checkout and heart logs.
    const machine: MachineProbe = {
      freeDiskGb: () => 10,
      git: async () => "a".repeat(40),
      tail: async () => "log line",
    };
    for (const project of ["app", null])
      for (const t of inspectorTools({ ...heart.inspectorContext(project), machine }))
        for (const input of [...(inputs[t.name] ?? []), undefined, { bogus: 1 }]) await t.handler(input);
    expect(dump(db)).toBe(before.db);
    expect(JSON.stringify([...backend.cards], null, 0)).toBe(before.backend);
    expect(backend.comments).toEqual([]);
    expect(backend.prs).toEqual([]);
  });
});

/** Caches a card the way the heart's card cache holds it. */
function cache(db: Db, c: Card, updatedAt = "2026-12-08T10:00:00.000Z"): void {
  db.run(
    "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    c.project,
    c.id,
    c.status,
    c.risk,
    JSON.stringify(c),
    updatedAt,
  );
}

describe("inspector queue tools", () => {
  it("tells why each Ready card does not start, one card for each kind of reason", async () => {
    const { heart, db, settings } = setup();
    // Eat reasons alone: self-consumption would start the cards of projects that do not eat.
    settings.update({
      scheduler: { maxAgents: 1, sharedFileConcurrency: 1 },
      selfConsumption: { mode: "off" },
    });
    heart.running.set("app/APP-1", Promise.resolve());
    cache(db, card("APP-1", { status: "in_progress", writeScope: ["src/a/**"] }));
    db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-1', ?, '2026-12-08T10:00:00Z')",
      JSON.stringify([{ repo: "web", glob: "src/a/**" }]),
    );
    cache(db, card("APP-2", { status: "backlog" }));
    cache(db, card("APP-10", { dependsOn: ["APP-2"], writeScope: ["src/b/**"] }));
    cache(db, card("APP-12", { consumes: ["ghost"], writeScope: ["src/c/**"] }));
    cache(db, card("APP-13", { writeScope: ["src/a/deep/**"] }));
    cache(db, card("APP-14", { writeScope: ["src/z/**"] }));
    cache(db, card("PAU-1", { project: "paused", writeScope: ["src/p/**"] }));
    cache(db, card("OFF-1", { project: "off", writeScope: ["src/o/**"] }));
    db.run("INSERT INTO eats (project, state, reason, started_at) VALUES ('app', 'eating', NULL, 'x')");
    db.run(
      "INSERT INTO eats (project, state, reason, started_at) VALUES ('paused', 'paused', 'session quota used', 'x')",
    );
    const out = await tool(heart.inspectorTools(null), "inspect_scheduler").handler({});
    expect(out).toContain("Running: 1 card(s)");
    expect(out).toMatch(/app\/APP-10 .*unmet dependency: APP-2 \(backlog\)/);
    expect(out).toMatch(/app\/APP-12 .*unproduced contract: .*ghost/);
    expect(out).toMatch(/app\/APP-13 .*scope overlap: .*APP-1/);
    expect(out).toMatch(/app\/APP-14 .*parallelism limit/);
    expect(out).toMatch(/paused\/PAU-1 .*eat paused: session quota used/);
    expect(out).toMatch(/off\/OFF-1 .*eat is off/);
  });

  it("starts a card that nothing holds, and lists Ready cards in pick order", async () => {
    const { heart, db } = setup();
    cache(db, card("APP-5", { createdAt: "2026-12-02T00:00:00Z", writeScope: ["src/y/**"] }));
    cache(db, card("APP-4", { createdAt: "2026-12-01T00:00:00Z", writeScope: ["src/x/**"] }));
    db.run("INSERT INTO eats (project, state, reason, started_at) VALUES ('app', 'eating', NULL, 'x')");
    const out = await tool(heart.inspectorTools(null), "inspect_scheduler").handler({});
    expect(out.indexOf("APP-4")).toBeLessThan(out.indexOf("APP-5"));
    expect(out).toMatch(/APP-4 .*starts at the next tick/);
    expect(out).toMatch(/APP-5 .*starts at the next tick/);
  });

  it("names a card paused for quota and when it wakes", async () => {
    const { heart, db } = setup();
    cache(db, card("APP-1"));
    db.run("INSERT INTO eats (project, state, reason, started_at) VALUES ('app', 'eating', NULL, 'x')");
    db.run(
      `INSERT INTO quota_wakeups (project, card_id, runtime, quota_window, wake_at, parked, attempts, loops, created_at)
       VALUES ('app', 'APP-1', 'fake', 'weekly', '2026-12-10T00:00:00.000Z', 0, 0, 0, '2026-12-09T11:00:00.000Z')`,
    );
    const out = await tool(heart.inspectorTools("app"), "inspect_scheduler").handler({});
    expect(out).toContain("quota: paused for the weekly window until 2026-12-10T00:00:00.000Z");
  });

  it("names a red main as what holds a card", async () => {
    const { heart, db } = setup();
    cache(db, card("APP-1"));
    db.run("INSERT INTO eats (project, state, reason, started_at) VALUES ('app', 'eating', NULL, 'x')");
    heart.mainHealth.set("app", "web", {
      phase: "red",
      sha: "abc",
      head: "abc",
      lastGreen: null,
      since: "2026-12-09T11:00:00Z",
      openedAt: "2026-12-09T11:00:00Z",
      failure: { summary: "test failed", details: "" },
      fixCard: "FIX-1",
      revert: null,
      notified: true,
    });
    const out = await tool(heart.inspectorTools("app"), "inspect_scheduler").handler({});
    expect(out).toMatch(/APP-1 .*main of web is red since .*FIX-1/);
  });

  it("shows the interview queue with entries, age, slots in use and its limit", async () => {
    const { heart, db } = setup();
    db.run(
      "INSERT INTO interview_queues (project, lane, mode, state, started_at) VALUES ('app', 'near-term', 'autonomous', 'running', '2026-12-09T10:00:00Z')",
    );
    db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, cost_usd, started_at)
       VALUES ('s-int', 'app', 'head', 'live', 't', 'APP-2', 'fake', 'standard', 'head', 0, '2026-12-09T11:00:00Z')`,
    );
    const entry = (card: string, state: string, position: number, session: string | null) =>
      db.run(
        "INSERT INTO interview_entries (project, card_id, title, position, state, session_id) VALUES ('app', ?, ?, ?, ?, ?)",
        card,
        `Title ${card}`,
        position,
        state,
        session,
      );
    entry("APP-2", "open", 1, "s-int");
    entry("APP-3", "queued", 2, null);
    const out = await tool(heart.inspectorTools("app"), "inspect_interviews").handler({});
    expect(out).toMatch(/Project app: lane near-term, autonomous mode, queue running.*Slots 1\/\d+ in use/);
    expect(out).toContain("- APP-2 [open] age=1h0m session=s-int");
    expect(out).toContain("- APP-3 [queued] age=2h0m (queue's)");
  });

  it("lists the merge queue in order with approval needs", async () => {
    const { heart, db } = setup();
    cache(
      db,
      card("APP-21", { status: "awaiting_approval", risk: "low", title: "Publish the package to npm" }),
      "2026-12-08T09:00:00.000Z",
    );
    cache(db, card("APP-20", { status: "review", risk: "high" }), "2026-12-08T08:00:00.000Z");
    cache(db, card("APP-22", { status: "ready" }));
    cache(db, card("APP-23", { status: "review", acceptance: ["Delete all archived records"] }));
    db.kvSet("pr:app/APP-20", JSON.stringify({ number: 7, url: "u", branch: "b" }));
    const out = await tool(heart.inspectorTools("app"), "inspect_merge_queue").handler({});
    expect(out.indexOf("APP-20")).toBeLessThan(out.indexOf("APP-21"));
    expect(out).not.toContain("APP-22");
    expect(out).toMatch(/APP-20 \[review\].*PR #7 checks=unknown approval=not needed/);
    expect(out).toMatch(
      /APP-21 \[awaiting_approval\].*approval=needed, waiting for the user.*publishes outside/,
    );
    expect(out).toMatch(/APP-23 \[review\].*approval=needed.*deletes data/);
  });

  it("does not predict approval from a write scope that merely allows the Constitution", async () => {
    const { heart, db } = setup();
    cache(db, card("APP-30", { status: "review", writeScope: ["brain/**"] }));
    cache(db, card("APP-31", { status: "review", writeScope: ["src/app.ts"] }));
    cache(db, card("APP-32", { status: "awaiting_approval", writeScope: ["brain/**"] }));
    const out = await tool(heart.inspectorTools("app"), "inspect_merge_queue").handler({});
    expect(out).toMatch(
      /APP-30 \[review\].*approval=not needed unless its branch changes the Constitution \(brain\/constitution\.md\)/,
    );
    expect(out).toMatch(/APP-31 \[review\].*approval=not needed — /);
    // Waiting with no recorded reason: the write scope alone never names the Constitution as the reason.
    expect(out).toMatch(
      /APP-32 \[awaiting_approval\].*approval=needed, waiting for the user \(the merge queue holds no reason for it\) — /,
    );
  });

  it("reports a pending approval with the reason the runner recorded, not one inferred from the card", async () => {
    const { heart, db } = setup();
    const waits = (id: string, note: string, extra: Partial<Card> = {}) => {
      cache(db, card(id, { status: "awaiting_approval", ...extra }));
      new QueueStore(db).put({
        project: "app",
        card: id,
        title: id,
        repo: "web",
        risk: "low",
        seq: Number(id.slice(4)),
        joinedAt: "2026-12-08T09:00:00.000Z",
        critical: false,
        dependsOn: [],
        files: [],
        diffSize: 0,
        pr: null,
        state: "approval",
        note,
      });
    };
    // Its words say it publishes, and its branch also changes the Constitution: the runner recorded the latter.
    waits("APP-40", approvalWaitReason("constitution"), { title: "Publish the package to npm" });
    // Asked again after a restart (CardRunner.resumeApproval records the bare reason).
    waits("APP-41", irreversibleReason("data-deletion"), { writeScope: ["brain/**"] });
    // Queued for its merge, not for an approval: its entry gives no approval reason.
    cache(db, card("APP-42", { status: "review" }));
    new QueueStore(db).put({
      ...(new QueueStore(db).get("app", "APP-41") as QueueEntryView),
      card: "APP-42",
      state: "queued",
      note: "tested with APP-3",
    });
    const out = await tool(heart.inspectorTools("app"), "inspect_merge_queue").handler({});
    const line = (id: string) => out.split("\n").find((l) => l.includes(id)) ?? "";
    expect(line("APP-40")).toContain(
      "approval=needed, waiting for the user because it changes the Constitution (brain/constitution.md) — ",
    );
    expect(line("APP-40")).not.toContain("publishes outside");
    expect(line("APP-41")).toContain("approval=needed, waiting for the user because it deletes data");
    expect(line("APP-41")).not.toContain("Constitution");
    expect(line("APP-42")).toContain("approval=not needed — ");
  });

  it("shows the CI state of each card in the merge queue as the heart's backend reads it", async () => {
    const { heart, db, backend } = setup();
    heart.projects.upsert({
      slug: "app",
      name: "App",
      repos: [{ name: "web", path: "/nowhere", github: "me/app" }],
    });
    cache(db, card("APP-20", { status: "review" }));
    db.kvSet("branch:app/APP-20", "feat/APP-20");
    backend.checkStates = ["pending"];
    const out = await tool(heart.inspectorTools("app"), "inspect_merge_queue").handler({});
    expect(out).toMatch(/APP-20 \[review\].*checks=pending/);
  });

  it("says why a card's CI state cannot be read", async () => {
    const { heart, db } = setup();
    cache(db, card("APP-20", { status: "review" }));
    db.kvSet("branch:app/APP-20", "feat/APP-20");
    const out = await tool(heart.inspectorTools("app"), "inspect_merge_queue").handler({});
    expect(out).toContain("checks=unreadable (project app is not registered)");
  });

  it("names the provider rate limit as the parallelism limit", async () => {
    const { heart, db } = setup({ rateLimitedRecently: true });
    heart.running.set("app/APP-1", Promise.resolve());
    cache(db, card("APP-1", { status: "in_progress", writeScope: ["src/a/**"] }));
    db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-1', ?, 'x')",
      JSON.stringify([{ repo: "web", glob: "src/a/**" }]),
    );
    cache(db, card("APP-2", { writeScope: ["src/b/**"] }));
    cache(db, card("APP-3", { writeScope: ["src/c/**"] }));
    db.run("INSERT INTO eats (project, state, reason, started_at) VALUES ('app', 'eating', NULL, 'x')");
    const out = await tool(heart.inspectorTools(null), "inspect_scheduler").handler({});
    expect(out).toMatch(/APP-3 .*parallelism limit: provider rate limit/);
  });

  it("says per project whether eat is on, paused or off, and why", async () => {
    const { heart, db } = setup();
    cache(db, card("APP-1"));
    db.run(
      "INSERT INTO eats (project, state, reason, started_at) VALUES ('app', 'paused', 'weekly quota', 'x')",
    );
    cache(db, card("OTH-1", { project: "other" }));
    const out = await tool(heart.inspectorTools(null), "inspect_eat").handler({});
    expect(out).toMatch(/^Self-consumption: (on|off)/);
    expect(out).toContain("app: paused — weekly quota");
    expect(out).toMatch(/other: off — /);
  });

  it("shows the session start limiter's queue in the scheduler's view (HEART-167)", async () => {
    const { heart, settings } = setup();
    settings.update({
      runtimes: { fake: { enabled: true } },
      roles: { judge: [{ runtime: "fake", tier: "reasoning" }] },
      sessions: { startsPerMinute: 1, maxConcurrent: 4 },
    });
    const judge = (project: string, title: string) =>
      heart.sessions.start({
        project,
        kind: "judge",
        role: "judge",
        risk: "low",
        title,
        cardId: null,
        cwd: heart.d.paths.home,
        level: "investigator",
        instructions: "",
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
      });
    judge("app", "first question");
    judge("app", "scope of APP-7");
    judge("other", "scope of OTH-3");
    const all = await tool(heart.inspectorTools(null), "inspect_scheduler").handler({});
    expect(all).toContain(
      "Session starts: 1/1 in the last minute; 1/4 sessions that are not fangs working; 2 waiting to start",
    );
    expect(all).toMatch(/1\. judge app "scope of APP-7" waiting 0m/);
    expect(all).toMatch(/2\. judge other "scope of OTH-3" waiting 0m/);
    // A project's own session sees the counts, and only its project's waiting sessions.
    const own = await tool(heart.inspectorTools("app"), "inspect_scheduler").handler({});
    expect(own).toContain("scope of APP-7");
    expect(own).not.toContain("OTH-3");
  });

  it("shows the spend rate and the spend alarm's pause in the scheduler's view (HEART-168)", async () => {
    const { heart } = setup();
    const limiter = heart.sessions.limiter;
    limiter.noteSpend({
      at: "2026-12-10T22:32:00.000Z",
      windowPoints: 16.9,
      minutes: 15,
      topRole: { role: "judge", usd: 30 },
    });
    limiter.pause({
      since: "2026-12-10T22:32:00.000Z",
      until: "2999-01-01T00:00:00.000Z",
      reason: "Spend alarm: role judge spent $30 in the last hour (limit $15).",
      kept: () => false,
    });
    const out = await tool(heart.inspectorTools("app"), "inspect_scheduler").handler({});
    expect(out).toContain(
      "Spend rate of sessions that are not fangs: session window +16.9 points in 15 minutes; top role judge $30 in the last hour.",
    );
    expect(out).toContain("Paused by the spend alarm since 2026-12-10T22:32:00.000Z");
    expect(out).toContain("role judge spent $30 in the last hour (limit $15)");
  });
});
