import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { CardStatus } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { cwdFolderName } from "../pipeline/runner";
import { footprintLine } from "./footprint";
import { Janitor, type JanitorDeps } from "./janitor";

const NOW = new Date("2026-12-06T12:00:00Z");
const DAY = 86_400_000;
const KB = 1024;

function write(path: string, bytes = 1): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "x".repeat(bytes));
  return path;
}

function age(path: string, ms: number): void {
  const t = new Date(NOW.getTime() - ms);
  utimesSync(path, t, t);
}

function setup(over: Partial<JanitorDeps> = {}, settings = { budgetGb: 10, logMaxMb: 1 }) {
  const root = tempDir("janitor");
  const home = join(root, "home");
  const agentTemp = join(root, "agent-tmp");
  const dirs = {
    home,
    worktrees: join(home, "worktrees"),
    stores: join(home, "stores"),
    sessionTemp: join(home, "tmp"),
    transcripts: join(home, "transcripts"),
    logs: join(home, "logs"),
    heartLogs: join(root, "Library", "Logs", "boros"),
    agentTemp: [agentTemp],
    sharedTemp: [join(root, "shared-tmp")],
  };
  for (const d of Object.values(dirs).flat()) mkdirSync(d, { recursive: true });
  const notes: Array<{ title: string; body: string }> = [];
  const removedWorktrees: string[] = [];
  const janitor = new Janitor({
    dirs,
    liveSessions: () => new Set(),
    runningCards: () => new Set(),
    cardStatus: () => null,
    removeWorktree: async (project, card) => {
      removedWorktrees.push(`${project}/${card}`);
    },
    pruneTranscripts: () => [],
    settings: () => settings,
    notify: (title, body) => notes.push({ title, body }),
    now: () => NOW,
    ...over,
  });
  const sharedTemp = join(root, "shared-tmp");
  return { root, dirs, sharedTemp, agentTemp, janitor, notes, removedWorktrees, settings };
}

describe("Janitor hourly leftovers", () => {
  it("removes the temp folders of ended sessions and keeps the running ones'", async () => {
    const { dirs, janitor } = setup({ liveSessions: () => new Set(["live"]) });
    write(join(dirs.sessionTemp, "ended", "store", "big"));
    write(join(dirs.sessionTemp, "live", "file"));
    await janitor.sweep();
    expect(existsSync(join(dirs.sessionTemp, "ended"))).toBe(false);
    expect(existsSync(join(dirs.sessionTemp, "live", "file"))).toBe(true);
  });

  it("removes agent temp folders of cards no longer running and stale mktemp leftovers only", async () => {
    let running = new Set<string>(["app/APP-1"]);
    const env = setup({ runningCards: () => running });
    const { agentTemp, dirs } = env;
    const card = (id: string) => join(agentTemp, cwdFolderName(join(dirs.worktrees, "app", id)));
    mkdirSync(card("APP-1"), { recursive: true });
    mkdirSync(card("APP-10"), { recursive: true });
    const user = join(agentTemp, "-Users-me-Dev-elsewhere");
    mkdirSync(user);
    const stale = join(agentTemp, "check.AbC123");
    write(join(stale, "log"));
    age(stale, 2 * DAY);
    const fresh = join(agentTemp, "tmp.Xy81kdQ");
    mkdirSync(fresh);
    age(fresh, 60_000);
    const report = await env.janitor.sweep();
    expect(existsSync(card("APP-1"))).toBe(true);
    expect(existsSync(card("APP-10"))).toBe(false);
    expect(existsSync(user)).toBe(true);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(report.removed.map((r) => r.path).sort()).toEqual([card("APP-10"), stale].sort());
    running = new Set();
    await env.janitor.sweep();
    expect(existsSync(card("APP-1"))).toBe(false);
  });

  it("removes boros test folders older than a day from the temp folders", async () => {
    const env = setup();
    const folder = (root: string, name: string, ms: number) => {
      const path = join(root, name);
      write(join(path, "repo", "file"));
      age(path, ms);
      return path;
    };
    const old = [
      folder(env.sharedTemp, "boros-e2e-AbC123", 2 * DAY),
      folder(env.sharedTemp, "boros-run-Xy81kd", 2 * DAY),
      folder(env.sharedTemp, "boros-t0a1b2c3d-agent-temp-Xy81kd", 2 * DAY),
      folder(env.agentTemp, "boros-write-AbC123", 2 * DAY),
    ];
    const kept = [
      folder(env.sharedTemp, "boros-e2e-Fresh1", 60_000),
      folder(env.sharedTemp, "boros-settings", 2 * DAY),
      folder(env.sharedTemp, "someone-else-AbC123", 2 * DAY),
    ];
    const file = write(join(env.sharedTemp, "boros-note-AbC123"));
    age(file, 2 * DAY);
    const outside = tempDir("janitor-linked");
    age(outside, 2 * DAY);
    const link = join(env.sharedTemp, "boros-link-AbC123");
    symlinkSync(outside, link);
    const report = await env.janitor.sweep();
    expect(old.filter((p) => existsSync(p))).toEqual([]);
    expect([...kept, file, link, outside].filter((p) => !existsSync(p))).toEqual([]);
    expect(report.removed.map((r) => basename(r.path)).sort()).toEqual(old.map((p) => basename(p)).sort());
  });

  it("removes worktrees of done and cancelled cards that are not running", async () => {
    const statuses: Record<string, CardStatus> = {
      "APP-1": "done",
      "APP-2": "cancelled",
      "APP-3": "blocked",
      "APP-4": "done",
    };
    const env = setup({
      cardStatus: (_p, c) => statuses[c] ?? null,
      runningCards: () => new Set(["app/APP-4"]),
    });
    for (const id of ["APP-1", "APP-2", "APP-3", "APP-4", "UNKNOWN-1"])
      mkdirSync(join(env.dirs.worktrees, "app", id), { recursive: true });
    await env.janitor.sweep();
    expect(env.removedWorktrees.sort()).toEqual(["app/APP-1", "app/APP-2"]);
  });

  it("never removes the worktree of a card with a stored checkpoint, whatever its status", async () => {
    const env = setup({
      cardStatus: () => "cancelled",
      checkpointed: () => new Set(["app/APP-1"]),
    });
    for (const id of ["APP-1", "APP-2"]) mkdirSync(join(env.dirs.worktrees, "app", id), { recursive: true });
    await env.janitor.sweep();
    expect(env.removedWorktrees).toEqual(["app/APP-2"]);
  });

  it("prunes transcripts through the sessions' retention rule and reports what went", async () => {
    let asked = 0;
    const env = setup({
      pruneTranscripts: () => {
        asked++;
        return ["/state/transcripts/old.jsonl"];
      },
    });
    const report = await env.janitor.sweep();
    expect(asked).toBe(1);
    expect(report.removed).toContainEqual({
      category: "transcripts",
      path: "/state/transcripts/old.jsonl",
      why: "transcript past the retention",
    });
  });

  it("rotates a heart log over the size cap, keeping one previous copy", async () => {
    const env = setup({}, { budgetGb: 10, logMaxMb: 0.01 });
    const big = write(join(env.dirs.logs, "heart.log"), 20 * KB);
    const small = write(join(env.dirs.logs, "heart.err.log"), KB);
    const report = await env.janitor.sweep();
    expect(report.rotated).toEqual([big]);
    expect(statSync(big).size).toBe(0);
    expect(readFileSync(`${big}.1`, "utf8")).toHaveLength(20 * KB);
    expect(statSync(small).size).toBe(KB);
  });

  it("rotates the heart's own logs in their folder outside the state folder", async () => {
    const env = setup({}, { budgetGb: 10, logMaxMb: 0.01 });
    const big = write(join(env.dirs.heartLogs, "heart.log"), 20 * KB);
    const report = await env.janitor.sweep();
    expect(report.rotated).toEqual([big]);
    expect(statSync(big).size).toBe(0);
    expect(readFileSync(`${big}.1`, "utf8")).toHaveLength(20 * KB);
    expect(report.footprint.bytes.logs).toBeGreaterThanOrEqual(20 * KB);
  });

  it("never deletes outside its folders: a link to elsewhere loses only the link", async () => {
    const env = setup();
    const outside = tempDir("janitor-outside");
    const precious = write(join(outside, "precious"));
    symlinkSync(outside, join(env.dirs.sessionTemp, "ended-session"));
    symlinkSync(outside, join(env.agentTemp, "tmp.Linked1"));
    await env.janitor.sweep();
    expect(existsSync(precious)).toBe(true);
    expect(existsSync(join(env.dirs.sessionTemp, "ended-session"))).toBe(false);
  });

  it("never hands a link in the worktrees folder to be removed as a worktree", async () => {
    const env = setup({ cardStatus: () => "done" });
    const outside = tempDir("janitor-wt");
    mkdirSync(join(env.dirs.worktrees, "app"), { recursive: true });
    symlinkSync(outside, join(env.dirs.worktrees, "app", "APP-1"));
    await env.janitor.sweep();
    expect(env.removedWorktrees).toEqual([]);
    expect(existsSync(outside)).toBe(true);
  });
});

describe("Janitor disk budget", () => {
  const budgetGb = (bytes: number) => bytes / 1024 ** 3;

  it("deletes the oldest removable items first until under the budget, and notifies once", async () => {
    const env = setup(
      { liveSessions: () => new Set(["live"]) },
      { budgetGb: budgetGb(200 * KB), logMaxMb: 50 },
    );
    const oldest = write(join(env.dirs.transcripts, "a.jsonl"), 200 * KB);
    age(oldest, 5 * DAY);
    const store = join(env.dirs.stores, "app", "pnpm");
    write(join(store, "pkg"), 200 * KB);
    age(store, 3 * DAY);
    const newest = write(join(env.dirs.transcripts, "b.jsonl"), 50 * KB);
    age(newest, DAY);
    const live = write(join(env.dirs.transcripts, "live.jsonl"), 10 * KB);
    age(live, 10 * DAY);
    const report = await env.janitor.sweep();
    expect(report.overBudget.map((r) => r.path)).toEqual([oldest, store]);
    expect(existsSync(newest)).toBe(true);
    expect(existsSync(live)).toBe(true);
    expect(report.footprint.total).toBeLessThanOrEqual(200 * KB);
    expect(env.notes).toHaveLength(1);
    expect(env.notes[0]?.title).toBe("Disk budget: removed 2 oldest items");
    expect(env.notes[0]?.body).toContain(oldest);
    expect(env.notes[0]?.body).toContain(store);
  });

  it("deletes the heart's rotated log copy when over the budget, never the live log", async () => {
    const env = setup({}, { budgetGb: budgetGb(KB), logMaxMb: 50 });
    const live = write(join(env.dirs.heartLogs, "heart.log"), 10);
    const copy = write(join(env.dirs.heartLogs, "heart.log.1"), 100 * KB);
    const report = await env.janitor.sweep();
    expect(report.overBudget.map((r) => r.path)).toEqual([copy]);
    expect(existsSync(live)).toBe(true);
  });

  it("keeps the package store of a project with a running card", async () => {
    const env = setup(
      { runningCards: () => new Set(["app/APP-1"]) },
      { budgetGb: budgetGb(KB), logMaxMb: 50 },
    );
    const store = write(join(env.dirs.stores, "app", "pnpm", "pkg"), 100 * KB);
    await env.janitor.sweep();
    expect(existsSync(store)).toBe(true);
    expect(env.notes).toEqual([]);
  });

  it("keeps the package store of a project whose card starts while the janitor measures", async () => {
    // The card starts after the janitor has listed what it may delete (its third look at the running cards).
    let looks = 0;
    const env = setup(
      { runningCards: () => (++looks > 3 ? new Set(["app/APP-1"]) : new Set()) },
      { budgetGb: budgetGb(KB), logMaxMb: 50 },
    );
    const store = write(join(env.dirs.stores, "app", "pnpm", "pkg"), 100 * KB);
    const report = await env.janitor.sweep();
    expect(existsSync(store)).toBe(true);
    expect(report.overBudget).toEqual([]);
  });

  it("keeps the transcript of a session that starts while the janitor measures", async () => {
    let looks = 0;
    const env = setup(
      { liveSessions: () => (++looks > 2 ? new Set(["s1"]) : new Set()) },
      { budgetGb: budgetGb(KB), logMaxMb: 50 },
    );
    const transcript = write(join(env.dirs.transcripts, "s1.jsonl"), 100 * KB);
    await env.janitor.sweep();
    expect(existsSync(transcript)).toBe(true);
  });

  it("keeps deleting when a removed item frees less than its own size", async () => {
    const env = setup(
      { runningCards: () => new Set(["app/APP-1"]) },
      { budgetGb: budgetGb(300 * KB), logMaxMb: 50 },
    );
    const stored = write(join(env.dirs.stores, "app", "pnpm", "pkg"), 200 * KB);
    // Linked to the store: full size on its own, nothing in the total.
    const shared = join(env.agentTemp, "tmp.Shared1");
    mkdirSync(shared);
    linkSync(stored, join(shared, "pkg"));
    age(shared, DAY / 8);
    const transcript = write(join(env.dirs.transcripts, "a.jsonl"), 200 * KB);
    age(transcript, 60_000);
    const report = await env.janitor.sweep();
    expect(report.overBudget.map((r) => r.path)).toEqual([shared, transcript]);
    expect(report.footprint.total).toBeLessThanOrEqual(300 * KB);
  });

  it("sends nothing while under the budget", async () => {
    const env = setup();
    write(join(env.dirs.transcripts, "a.jsonl"), KB);
    const report = await env.janitor.sweep();
    expect(report.overBudget).toEqual([]);
    expect(env.notes).toEqual([]);
  });
});

describe("Janitor footprint", () => {
  it("measures each category and shows it with the free space", async () => {
    const env = setup();
    write(join(env.dirs.worktrees, "app", "APP-1", "file"), 64 * KB);
    write(join(env.dirs.stores, "app", "pnpm", "pkg"), 32 * KB);
    write(join(env.agentTemp, "x"), 16 * KB);
    expect(env.janitor.footprint()).toBeNull();
    const { footprint } = await env.janitor.sweep();
    expect(footprint.bytes.worktrees).toBeGreaterThanOrEqual(64 * KB);
    expect(footprint.bytes.stores).toBeGreaterThanOrEqual(32 * KB);
    expect(footprint.bytes.temp).toBeGreaterThanOrEqual(16 * KB);
    expect(footprint.total).toBe(
      footprint.bytes.worktrees +
        footprint.bytes.stores +
        footprint.bytes.temp +
        footprint.bytes.transcripts +
        footprint.bytes.logs,
    );
    expect(env.janitor.footprint()).toEqual(footprint);
    const line = footprintLine(footprint, 10, 120.34);
    expect(line).toMatch(
      /^Disk: boros uses .* of its 10 GB budget \(worktrees .*, stores .*, temp .*, transcripts .*, logs .*\); archive .*, kept outside the budget; 120\.3 GB free on the machine\.$/,
    );
  });

  it("says when nothing was measured yet", () => {
    expect(footprintLine(null, 10, null)).toBe(
      "Disk: boros's footprint is not measured yet; free space unknown.",
    );
  });
});

describe("Janitor and the archive (HEART-162)", () => {
  const budgetGb = (bytes: number) => bytes / 1024 ** 3;

  it("never deletes the archive, even over the budget", async () => {
    const env = setup({}, { budgetGb: budgetGb(10 * KB), logMaxMb: 50 });
    const month = write(join(env.dirs.home, "archive", "2026-01.jsonl"), 200 * KB);
    age(month, 300 * DAY);
    const transcript = write(join(env.dirs.transcripts, "a.jsonl"), 50 * KB);
    age(transcript, 5 * DAY);
    const report = await env.janitor.sweep();
    expect(report.overBudget.map((r) => r.path)).toEqual([transcript]);
    expect(existsSync(month)).toBe(true);
  });

  it("shows the archive's size in the disk report, outside the budget's total", async () => {
    const env = setup();
    write(join(env.dirs.home, "archive", "2026-01.jsonl"), 128 * KB);
    const { footprint } = await env.janitor.sweep();
    expect(footprint.archive).toBeGreaterThanOrEqual(128 * KB);
    expect(footprint.total).toBeLessThan(128 * KB);
    expect(footprintLine(footprint, 10, null)).toContain("; archive 0 MB, kept outside the budget;");
  });
});
