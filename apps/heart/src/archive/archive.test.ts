import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { SessionManager } from "../sessions/manager";
import { SettingsStore } from "../settings/store";
import { Archive, archiveIn } from "./archive";

const brain = join(import.meta.dirname, "../../../../brain");
const NOW = new Date("2026-12-12T12:00:00.000Z");
const DAY_MS = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY_MS);

function setup() {
  const home = tempDir("archive");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(home, "settings.yaml"),
    changelogFile: join(home, "changelog.jsonl"),
  });
  const db = new Db(":memory:");
  const problems: Error[] = [];
  const transcripts = join(home, "transcripts");
  const sessions = new SessionManager({
    db,
    hub: new Hub(),
    settings,
    adapters: {},
    transcriptsDir: transcripts,
    usage: { onRateLimit: () => {} },
    isolated: () => true,
    brainVersion: "1.0.0",
    problem: (e) => problems.push(e),
    now: () => NOW,
  });
  /** A session that ended `days` ago, with two stored messages and its transcript file. */
  const ended = (id: string, days: number) => {
    const end = daysAgo(days).toISOString();
    db.run(
      "INSERT INTO sessions (id, project, kind, state, title, runtime, tier, role, started_at, ended_at) VALUES (?, 'app', 'fang', 'ended', 't', 'fake', 'standard', 'fang', ?, ?)",
      id,
      end,
      end,
    );
    const lines: string[] = [];
    for (const [n, role] of ["user", "assistant"].entries()) {
      const message = { id: `${id}-m${n}`, sessionId: id, role, text: `${role} says ${n}`, at: end };
      db.run(
        "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, ?, ?, ?, ?)",
        message.id,
        id,
        role,
        message.text,
        end,
      );
      lines.push(JSON.stringify(message));
    }
    mkdirSync(transcripts, { recursive: true });
    const file = join(transcripts, `${id}.jsonl`);
    writeFileSync(file, `${lines.join("\n")}\n`);
    utimesSync(file, daysAgo(days), daysAgo(days));
    return file;
  };
  const stored = (id: string) =>
    db.all<{ id: string }>("SELECT id FROM messages WHERE session_id = ?", id).map((m) => m.id);
  return { home, settings, sessions, db, ended, stored, problems, archive: archiveIn(home) };
}

describe("archiving sessions past the retention", () => {
  it("appends an old session's transcript and messages to its month's archive before deleting them", async () => {
    const t = setup();
    const file = t.ended("old", 31);
    const recent = t.ended("recent", 29);
    expect(t.sessions.pruneTranscripts()).toEqual([file]);
    expect(existsSync(file)).toBe(false);
    expect(t.stored("old")).toEqual([]);
    expect(existsSync(recent)).toBe(true);
    expect(t.stored("recent")).toHaveLength(2);
    expect(readdirSync(t.archive)).toEqual([`${daysAgo(31).toISOString().slice(0, 7)}.jsonl`]);
    const archived = await new Archive({ dir: t.archive, enabled: () => true }).session("old");
    expect(archived?.messages.map((m) => m.text)).toEqual(["user says 0", "assistant says 1"]);
    expect(archived?.session?.id).toBe("old");
  });

  it("keeps a transcript line the messages table no longer has", async () => {
    const t = setup();
    const file = t.ended("old", 31);
    writeFileSync(
      file,
      `${readFileSync(file, "utf8")}${JSON.stringify({ id: "extra", sessionId: "old", role: "system", text: "only in the file", at: daysAgo(31).toISOString() })}\n`,
    );
    utimesSync(file, daysAgo(31), daysAgo(31));
    t.sessions.pruneTranscripts();
    const archived = await new Archive({ dir: t.archive, enabled: () => true }).session("old");
    expect(archived?.messages.map((m) => m.id)).toEqual(["old-m0", "old-m1", "extra"]);
  });

  it("deletes as before, archiving nothing, when archive.enabled is false", () => {
    const t = setup();
    t.settings.update({ archive: { enabled: false } });
    const file = t.ended("old", 31);
    expect(t.sessions.pruneTranscripts()).toEqual([file]);
    expect(t.stored("old")).toEqual([]);
    expect(existsSync(t.archive)).toBe(false);
  });

  it("archives by default", () => {
    expect(setup().settings.get().archive.enabled).toBe(true);
  });

  it("deletes nothing when archiving fails, and reports the failure once", () => {
    const t = setup();
    // A file where the archive's folder should be: no month can be appended.
    writeFileSync(t.archive, "not a folder");
    const file = t.ended("old", 31);
    expect(t.sessions.pruneTranscripts()).toEqual([]);
    expect(t.sessions.pruneTranscripts()).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(t.stored("old")).toHaveLength(2);
    expect(t.problems).toHaveLength(1);
    expect(t.problems[0]?.message).toContain("nothing past the retention was deleted");
  });
});

describe("the archive", () => {
  it("reports a failure again only after an append worked", () => {
    const dir = join(tempDir("archive-fail"), "archive");
    const reported: Error[] = [];
    const archive = new Archive({ dir, enabled: () => true, report: (e) => reported.push(e) });
    const event = {
      type: "event" as const,
      seq: 1,
      at: "2026-01-02T00:00:00.000Z",
      project: "",
      card: null,
      kind: "heart.started",
      actor: "heart",
      data: {},
    };
    writeFileSync(dir, "x");
    expect(archive.append([event])).toBe(false);
    expect(archive.append([event])).toBe(false);
    expect(reported).toHaveLength(1);
  });

  it("reads each archived event once, even when it was appended twice", async () => {
    const dir = join(tempDir("archive-twice"), "archive");
    const archive = new Archive({ dir, enabled: () => true });
    const event = (seq: number, at: string) => ({
      type: "event" as const,
      seq,
      at,
      project: "",
      card: null,
      kind: "heart.started",
      actor: "heart",
      data: { n: seq },
    });
    archive.append([event(1, "2026-01-02T00:00:00.000Z"), event(2, "2026-02-03T00:00:00.000Z")]);
    archive.append([event(1, "2026-01-02T00:00:00.000Z")]);
    expect(readdirSync(dir).sort()).toEqual(["2026-01.jsonl", "2026-02.jsonl"]);
    const all = await archive.events("2026-01-01T00:00:00.000Z", "2026-12-31T00:00:00.000Z");
    expect(all.map((e) => e.seq)).toEqual([1, 2]);
    const january = await archive.events("2026-01-01T00:00:00.000Z", "2026-01-31T23:59:59.999Z");
    expect(january.map((e) => e.seq)).toEqual([1]);
  });
});
