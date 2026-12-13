import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import { Heart } from "../heart";
import { borosPaths } from "../paths";
import { FakeAdapter } from "../runtimes/fake";
import { SettingsStore } from "../settings/store";
import { DEPLOY_FILE } from "../update/updater";
import type { MachineProbe } from "./probe";
import { inspectorTools } from "./registry";
import type { InspectorContext, InspectorTool } from "./types";

const brain = join(import.meta.dirname, "../../../../brain");
const NOW = new Date("2026-12-09T12:00:00Z");
const TOKEN = `ghp_${"a1B2".repeat(9)}`;

let heart: Heart | null = null;
afterEach(() => heart?.stop());

/** Free disk, git and log files as the tests say they are: nothing reads the real machine. */
interface FakeMachine extends MachineProbe {
  disk: Record<string, number>;
  refs: Record<string, string>;
  logs: Record<string, string>;
  calls: string[][];
}

function fakeMachine(): FakeMachine {
  const m: FakeMachine = {
    disk: {},
    refs: {},
    logs: {},
    calls: [],
    freeDiskGb: (path) => m.disk[path] ?? null,
    async git(_dir, args) {
      m.calls.push(args);
      if (args[0] === "rev-parse") return m.refs[args.at(-1) ?? ""] ?? null;
      if (args[0] === "rev-list") return m.refs[`count ${args.at(-1)}`] ?? null;
      return null;
    },
    async tail(file, maxBytes) {
      const text = m.logs[file];
      return text === undefined ? null : text.slice(-maxBytes);
    },
  };
  return m;
}

function setup(load: { cpu?: number; memory?: number; rateLimitedRecently?: boolean } = {}) {
  const root = tempDir("inspector-system");
  const paths = {
    ...borosPaths({
      BOROS_HOME: join(root, "home"),
      BOROS_DEV_ROOT: join(root, "Dev"),
      BOROS_SETTINGS_DIR: join(root, "Dev/boros-settings"),
      BOROS_REPO_DIR: join(import.meta.dirname, "../../../.."),
      BOROS_PREY_DIR: join(import.meta.dirname, "../../test/fixtures/prey"),
      BOROS_CONFIG: join(root, "config.yaml"),
    }),
    heartLogs: join(root, "Logs/boros"),
  };
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(paths.settingsRepo, "settings.yaml"),
    changelogFile: join(paths.settingsRepo, "changelog.jsonl"),
  });
  const db = new Db(":memory:");
  heart = new Heart({
    paths,
    db,
    settings,
    backend: new MemoryBackend(),
    adapters: { fake: new FakeAdapter() },
    update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
    agentTempDirs: [],
    now: () => NOW,
    signals: () => ({ cpu: 0, memory: 0, rateLimitedRecently: false, mergeQueue: 0, ...load }),
  });
  const machine = fakeMachine();
  const h = heart;
  const tools = (project: string | null, extra: Partial<InspectorContext> = {}): InspectorTool[] =>
    inspectorTools({ ...h.inspectorContext(project), machine, ...extra });
  return { heart: h, db, paths, machine, tools };
}

function tool(tools: InspectorTool[], name: string): InspectorTool {
  const found = tools.find((t) => t.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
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
    writeScope: [`src/${id}/**`],
    tokenBudget: 1000,
    acceptance: ["it works"],
    createdAt: "2026-12-01T00:00:00Z",
    references: [],
    ...extra,
  };
}

function cache(db: Db, c: Card): void {
  db.run(
    "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    c.project,
    c.id,
    c.status,
    c.risk,
    JSON.stringify(c),
    "2026-12-08T10:00:00.000Z",
  );
}

describe("inspect_economy", () => {
  it("gives each runtime's session and weekly windows with utilization and reset time", async () => {
    const { heart, tools } = setup();
    for (const [window, utilization, resetsAt] of [
      ["session", 0.42, "2026-12-09T15:00:00.000Z"],
      ["weekly", 0.9, "2026-12-14T00:00:00.000Z"],
    ] as const)
      heart.usage.onRateLimit("fake", {
        type: "rate_limit",
        window,
        windowMinutes: window === "session" ? 300 : 10_080,
        utilization,
        resetsAt,
        rejected: false,
        source: "test",
      });
    const out = JSON.parse(await tool(tools("app"), "inspect_economy").handler({}));
    expect(out.quota).toEqual([
      {
        runtime: "fake",
        session: expect.objectContaining({ utilizationPct: 42, resetsAt: "2026-12-09T15:00:00.000Z" }),
        weekly: expect.objectContaining({ utilizationPct: 90, resetsAt: "2026-12-14T00:00:00.000Z" }),
      },
    ]);
  });

  it("lists the pauses in force with their wake times, within the session's project", async () => {
    const { db, tools } = setup();
    db.run(
      `INSERT INTO quota_wakeups (project, card_id, runtime, quota_window, wake_at, parked, attempts, loops, created_at)
       VALUES ('app', 'APP-1', 'fake', 'weekly', '2026-12-10T00:00:00.000Z', 0, 0, 0, '2026-12-09T11:00:00.000Z'),
              ('other', 'OTH-1', 'fake', 'session', '2026-12-09T13:00:00.000Z', 0, 0, 0, '2026-12-09T11:00:00.000Z')`,
    );
    db.run(
      `INSERT INTO quota_wakeups (project, card_id, runtime, quota_window, wake_at, parked, attempts, loops, created_at, consumed_at)
       VALUES ('app', 'APP-2', 'fake', 'session', '2026-12-09T10:00:00.000Z', 0, 0, 0, 'x', '2026-12-09T10:00:00.000Z')`,
    );
    db.run(
      "INSERT INTO eats (project, state, reason, started_at) VALUES ('app', 'paused', 'weekly quota used', 'x')",
    );
    const mine = JSON.parse(await tool(tools("app"), "inspect_economy").handler({}));
    expect(mine.pauses).toEqual([
      {
        kind: "card",
        project: "app",
        card: "APP-1",
        runtime: "fake",
        window: "weekly",
        wakesAt: "2026-12-10T00:00:00.000Z",
        parked: false,
      },
      { kind: "eat", project: "app", reason: "weekly quota used" },
    ]);
    const all = JSON.parse(await tool(tools(null), "inspect_economy").handler({}));
    expect(all.pauses.map((p: { project: string }) => p.project)).toEqual(["other", "app", "app"]);
  });

  it("gives the parallelism decision with what limits it", async () => {
    const { heart, db, tools } = setup({ cpu: 0.99 });
    heart.running.set("app/APP-1", Promise.resolve());
    cache(db, card("APP-1", { status: "in_progress" }));
    cache(db, card("APP-2"));
    db.run("INSERT INTO eats (project, state, reason, started_at) VALUES ('app', 'eating', NULL, 'x')");
    const out = JSON.parse(await tool(tools("app"), "inspect_economy").handler({}));
    expect(out.parallelism).toMatchObject({ running: 1, couldStart: 1, allowed: 1, limitedBy: "CPU 99%" });
  });
});

describe("inspect_machine", () => {
  it("gives free disk for the data and projects folders, the footprint by folder, CPU and memory", async () => {
    const { paths, machine, tools } = setup({ cpu: 0.35, memory: 0.6 });
    machine.disk[paths.home] = 120.5;
    machine.disk[paths.devRoot] = 80;
    const footprint = {
      bytes: { worktrees: 2 * 1024 ** 3, stores: 1024 ** 3, temp: 0, transcripts: 5 * 1024 ** 2, logs: 0 },
      total: 3 * 1024 ** 3 + 5 * 1024 ** 2,
      at: "2026-12-09T11:00:00.000Z",
    };
    const out = await tool(tools(null, { footprint: () => footprint }), "inspect_machine").handler({});
    expect(out).toContain(`data folder ${paths.home}: 120.5 GB`);
    expect(out).toContain(`projects folder ${paths.devRoot}: 80.0 GB`);
    expect(out).toContain("Footprint: 3.0 GB in all, measured 2026-12-09T11:00:00.000Z");
    expect(out).toContain(`- worktrees: 2.0 GB (${paths.worktrees})`);
    expect(out).toContain(`- transcripts: 5 MB (${paths.transcripts})`);
    expect(out).toContain("CPU load: 35%");
    expect(out).toContain("Memory in use: 60%");
  });

  it("shows the archive's size, kept outside the total, when the janitor measured it", async () => {
    const { paths, tools } = setup();
    const footprint = {
      bytes: { worktrees: 0, stores: 0, temp: 0, transcripts: 0, logs: 0 },
      total: 0,
      at: "2026-12-09T11:00:00.000Z",
      archive: 3 * 1024 ** 3,
    };
    const out = await tool(tools(null, { footprint: () => footprint }), "inspect_machine").handler({});
    expect(out).toContain(
      `- archive: 3.0 GB (${join(paths.home, "archive")}), kept outside the total and the budget`,
    );
  });

  it("says when the disk or the footprint cannot be read yet", async () => {
    const { tools } = setup();
    const out = await tool(tools(null, { footprint: () => null }), "inspect_machine").handler({});
    expect(out).toMatch(/data folder .*: unknown/);
    expect(out).toContain("Footprint: not measured yet");
  });
});

describe("inspect_heart", () => {
  it("gives the running version, the checkout's and origin/main's commits, how far behind, the updater and the deploy", async () => {
    const { paths, machine, tools } = setup();
    const head = "a".repeat(40);
    const main = "b".repeat(40);
    machine.refs.HEAD = head;
    machine.refs["refs/remotes/origin/main"] = main;
    machine.refs[`count ${head}..${main}`] = "3";
    mkdirSync(paths.home, { recursive: true });
    writeFileSync(
      join(paths.home, DEPLOY_FILE),
      JSON.stringify({ from: "c".repeat(40), to: head, at: "2026-12-09T11:58:00.000Z", attempts: 1 }),
    );
    const build = async () => ({ version: "0.3.1", commit: head });
    const out = await tool(tools(null, { build }), "inspect_heart").handler({});
    expect(out).toContain(`Running: version 0.3.1, commit ${head}`);
    expect(out).toContain(`Checkout ${paths.repo}: commit ${head}.`);
    expect(out).toContain(`origin/main as last fetched: ${main}; the checkout is 3 commit(s) behind it.`);
    expect(out).toMatch(/Updater: runs main .*; no update is due; not holding new cards\./);
    expect(out).toContain(`Last deploy: {"from":"${"c".repeat(40)}","to":"${head}"`);
    // Read only: no fetch, nothing that reaches a remote or moves a ref.
    expect(machine.calls.map((a) => a[0])).toEqual(["rev-parse", "rev-parse", "rev-list"]);
  });

  it("says when the checkout moved since boot and when no deploy record is left", async () => {
    const { machine, tools } = setup();
    machine.refs.HEAD = "d".repeat(40);
    const build = async () => ({ version: "0.3.1", commit: "e".repeat(40) });
    const out = await tool(tools(null, { build }), "inspect_heart").handler({});
    expect(out).toContain("moved since boot");
    expect(out).toContain("origin/main as last fetched: no such ref");
    expect(out).toContain("Last deploy: no record");
  });
});

describe("inspect_logs", () => {
  it("tails the heart's log found through the heart's paths, masking a planted token", async () => {
    const { paths, machine, tools } = setup();
    const lines = Array.from({ length: 50 }, (_, i) => `line ${i}`);
    machine.logs[join(paths.heartLogs, "heart.log")] = `${[...lines, `pushed with ${TOKEN}`].join("\n")}\n`;
    const logs = tool(tools("app"), "inspect_logs");
    const out = await logs.handler({ lines: 3 });
    expect(out.split("\n")).toEqual([
      `Last 3 line(s) of ${join(paths.heartLogs, "heart.log")}:`,
      "line 48",
      "line 49",
      expect.stringContaining("[REDACTED GITHUB TOKEN]"),
    ]);
    expect(out).not.toContain(TOKEN);
  });

  it("reads the error log and filters by text", async () => {
    const { paths, machine, tools } = setup();
    machine.logs[join(paths.heartLogs, "heart.err.log")] = "tick failed: ENOSPC\nok\nTick failed again\n";
    const out = await tool(tools(null), "inspect_logs").handler({ log: "error", contains: "TICK FAILED" });
    expect(out).toContain("Last 2 line(s) containing");
    expect(out).toContain("tick failed: ENOSPC");
    expect(out).toContain("Tick failed again");
    expect(out).not.toMatch(/\nok/);
  });

  it("says when the log does not exist and refuses an unknown log", async () => {
    const { tools } = setup();
    const logs = tool(tools(null), "inspect_logs");
    expect(await logs.handler({})).toMatch(/^No heart log at /);
    expect(await logs.handler({ log: "system" })).toMatch(/^Invalid input for inspect_logs: log/);
  });

  it("reads a real log file through the local machine", async () => {
    const { paths, tools } = setup();
    mkdirSync(paths.heartLogs, { recursive: true });
    writeFileSync(join(paths.heartLogs, "heart.log"), "first\nsecond\n");
    const out = await tool(tools(null, { machine: undefined }), "inspect_logs").handler({ lines: 1 });
    expect(out.split("\n").slice(1)).toEqual(["second"]);
  });
});
