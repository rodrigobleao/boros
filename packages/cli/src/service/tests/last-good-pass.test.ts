import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Passes } from "@boros/application";
import { handClock, RecordedTroubles, TEST_POLICY } from "@boros/application/testing";
import { PolicySchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  keepWhenLastPassEndedWell,
  PAUSE_BETWEEN_KEPT_PASSES_MS,
  readWhenLastPassEndedWell,
} from "../last-good-pass.ts";

const disk = vi.hoisted(() => ({ refuses: false }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (disk.refuses) throw new Error("The disk is full.");
      fs.renameSync(from, to);
    },
  };
});

const START_MS = 1_000_000;
const FILE_OF_BOROS_BEFORE = '{"endedWellAt":77}';
const ABOUT = "the file of the last pass that ended well";
const nothing = () => {};
const UNWATCHED: Passes = { began: nothing, ended: nothing, idle: nothing };

let dataDir: string;
let file: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-last-good-pass-"));
  file = join(dataDir, "last-good-pass.json");
});
afterEach(() => {
  disk.refuses = false;
  rmSync(dataDir, { recursive: true, force: true });
});

function keepingPasses(watched = UNWATCHED) {
  const clock = handClock(START_MS);
  const troubles = new RecordedTroubles();
  const passes = keepWhenLastPassEndedWell(watched, { clock, troubles }, dataDir);
  return { clock, troubles, passes };
}
const contentOfFile = () => readFileSync(file, "utf8");

describe("the file of the last pass that ended well", () => {
  it("holds the instant at which the first pass of a boros ended well, and is one file of the data folder", () => {
    keepingPasses().passes.ended("well");

    expect(readdirSync(dataDir)).toEqual(["last-good-pass.json"]);
    expect(contentOfFile()).toBe('{"endedWellAt":1000000}');
    expect(readWhenLastPassEndedWell(dataDir)).toEqual({ kind: "ended", endedWellAt: START_MS });
  });

  it.each(["failed", "closing"] as const)(
    "is left as the boros before wrote it by a pass that ended as %s, until one ends well",
    (end) => {
      writeFileSync(file, FILE_OF_BOROS_BEFORE);
      const { passes } = keepingPasses();
      passes.ended(end);
      expect(contentOfFile()).toBe(FILE_OF_BOROS_BEFORE);

      passes.ended("well");
      expect(contentOfFile()).toBe('{"endedWellAt":1000000}');
    },
  );

  it("is written once for two passes close together, and again once the pause has passed", () => {
    const { clock, troubles, passes } = keepingPasses();
    passes.ended("well");
    clock.advance(4_999);
    passes.ended("well");
    expect(contentOfFile()).toBe('{"endedWellAt":1000000}');
    expect(troubles.told).toHaveLength(1);

    clock.advance(1);
    passes.ended("well");
    expect(contentOfFile()).toBe('{"endedWellAt":1005000}');
    expect(troubles.told).toHaveLength(2);
  });

  it("is written again at once when the clock was set back past the pause, so it names no instant ahead", () => {
    const { clock, passes } = keepingPasses();
    passes.ended("well");
    clock.advance(-60_000);
    passes.ended("well");
    expect(contentOfFile()).toBe('{"endedWellAt":940000}');
  });

  it("is written far more often than the shortest limit that the policy allows", () => {
    const isAllowed = (passMinutes: number) =>
      PolicySchema.safeParse({ ...TEST_POLICY, health: { passMinutes } }).success;
    expect([isAllowed(0), isAllowed(1)]).toEqual([false, true]);
    expect(PAUSE_BETWEEN_KEPT_PASSES_MS * 10).toBeLessThanOrEqual(60_000);
  });

  it("that cannot be written is a trouble, leaves the old one whole, and is written by the next good pass", () => {
    writeFileSync(file, FILE_OF_BOROS_BEFORE);
    const { clock, troubles, passes } = keepingPasses();
    disk.refuses = true;
    passes.ended("well");
    expect(contentOfFile()).toBe(FILE_OF_BOROS_BEFORE);

    disk.refuses = false;
    clock.advance(1);
    passes.ended("well");
    expect(contentOfFile()).toBe('{"endedWellAt":1000001}');
    expect(troubles.told).toEqual([
      {
        about: ABOUT,
        wrong: [
          "When the last pass of the work ended well could not be written, and is tried again when the next one does: The disk is full.",
        ],
      },
      { about: ABOUT, wrong: [] },
    ]);
    expect(troubles.kindOfEachSubject.get(ABOUT)).toBe("lasting");
  });

  it("changes nothing of what whoever watches the passes is told", () => {
    const heard: string[] = [];
    const { passes } = keepingPasses({
      began: () => heard.push("began"),
      ended: (end) => heard.push(`ended ${end}`),
      idle: () => heard.push("idle"),
    });
    passes.began();
    passes.ended("well");
    passes.idle();
    passes.ended("failed");
    expect(heard).toEqual(["began", "ended well", "idle", "ended failed"]);
  });
});

describe("reading when the last pass ended well", () => {
  it("answers that there is none when no pass ever did", () => {
    expect(readWhenLastPassEndedWell(dataDir)).toEqual({ kind: "none" });
  });

  it.each(["", '{"endedWellAt":17', "{}", '{"endedWellAt":"now"}', '{"endedWellAt":-1}'])(
    "answers that the file holds no instant when it is %j",
    (text) => {
      writeFileSync(file, text);
      expect(readWhenLastPassEndedWell(dataDir)).toEqual({
        kind: "unreadable",
        why: `The file ${file} holds no instant of a pass.`,
      });
    },
  );

  it("answers why when the system does not let the file be read", () => {
    mkdirSync(file);
    const read = readWhenLastPassEndedWell(dataDir);
    expect(read).toEqual({ kind: "unreadable", why: expect.stringContaining("EISDIR") });
    expect(read).toMatchObject({ why: expect.stringMatching(/^The file .+ cannot be read: ./) });
  });
});
