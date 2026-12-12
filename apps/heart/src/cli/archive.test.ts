import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Archive } from "../archive/archive";
import { archiveTime, runArchive } from "./archive";

function setup() {
  const dir = join(tempDir("archive-cli"), "archive");
  const archive = new Archive({ dir, enabled: () => true });
  const lines: string[] = [];
  const run = (...args: string[]) => runArchive(args, { dir, say: (l) => lines.push(l) });
  return { archive, lines, run };
}

const event = (seq: number, at: string) => ({
  type: "event" as const,
  seq,
  at,
  project: "app",
  card: null,
  kind: "heart.started",
  actor: "heart",
  data: { seq },
});

describe("boros archive", () => {
  it("cat prints an archived session's messages", async () => {
    const t = setup();
    t.archive.append([
      {
        type: "session",
        id: "s1",
        session: { id: "s1", ended_at: "2026-01-05T00:00:00.000Z" },
        messages: [
          { id: "m1", role: "user", text: "hello", at: "2026-01-04T00:00:00.000Z" },
          { id: "m2", role: "assistant", text: "hi", at: "2026-01-04T00:01:00.000Z" },
        ],
        transcript: [],
      },
    ]);
    expect(await t.run("cat", "s1")).toBe(0);
    expect(t.lines).toEqual([
      "[2026-01-04T00:00:00.000Z] user: hello",
      "[2026-01-04T00:01:00.000Z] assistant: hi",
    ]);
  });

  it("cat fails for a session the archive does not hold", async () => {
    const t = setup();
    expect(await t.run("cat", "missing")).toBe(1);
    expect(t.lines[0]).toContain("no archived session missing");
  });

  it("events prints the archived events between two dates, both days included", async () => {
    const t = setup();
    t.archive.append([
      event(1, "2026-01-01T10:00:00.000Z"),
      event(2, "2026-01-31T23:00:00.000Z"),
      event(3, "2026-02-01T00:00:00.000Z"),
    ]);
    expect(await t.run("events", "2026-01-01", "2026-01-31")).toBe(0);
    expect(t.lines.map((l) => JSON.parse(l).seq)).toEqual([1, 2]);
    expect(JSON.parse(t.lines[0] ?? "")).toEqual({
      seq: 1,
      at: "2026-01-01T10:00:00.000Z",
      project: "app",
      card: null,
      kind: "heart.started",
      actor: "heart",
      data: { seq: 1 },
    });
  });

  it("prints the usage for a wrong command", async () => {
    const t = setup();
    expect(await t.run("events", "not-a-date", "2026-01-31")).toBe(1);
    expect(t.lines[0]).toContain("usage: boros archive cat <session>");
  });

  it("reads a bare date as its first moment, or its last at the end of a range", () => {
    expect(archiveTime("2026-01-31")).toBe("2026-01-31T00:00:00.000Z");
    expect(archiveTime("2026-01-31", true)).toBe("2026-01-31T23:59:59.999Z");
    expect(archiveTime("nope")).toBeNull();
  });
});
