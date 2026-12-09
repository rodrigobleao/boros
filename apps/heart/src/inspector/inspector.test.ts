import { join } from "node:path";
import { type Card, CardStatus } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import { Heart } from "../heart";
import { borosPaths } from "../paths";
import { FakeAdapter } from "../runtimes/fake";
import { SettingsStore } from "../settings/store";
import { PAGE_CHARS } from "./page";
import { inspectorToolNames } from "./registry";
import type { InspectorTool } from "./types";

const brain = join(import.meta.dirname, "../../../../brain");

let heart: Heart | null = null;
afterEach(() => heart?.stop());

function setup() {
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
  });
  return { heart, db, backend };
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
      inspect_card_sessions: [{ cardId: "APP-1" }],
      inspect_notifications: [{ since: "2026-01-01T00:00:00Z" }, { since: "2026-01-01", card: "APP-1" }],
    };
    expect(Object.keys(inputs).sort()).toEqual(inspectorToolNames().sort());
    for (const project of ["app", null])
      for (const t of heart.inspectorTools(project))
        for (const input of [...(inputs[t.name] ?? []), undefined, { bogus: 1 }]) await t.handler(input);
    expect(dump(db)).toBe(before.db);
    expect(JSON.stringify([...backend.cards], null, 0)).toBe(before.backend);
    expect(backend.comments).toEqual([]);
    expect(backend.prs).toEqual([]);
  });
});
