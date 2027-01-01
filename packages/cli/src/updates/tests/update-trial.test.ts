import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommitIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UPDATE_TRIAL_FILE } from "../../constants.ts";
import {
  closeTrialOfUpdate,
  openTrialOfUpdate,
  readTrialOfUpdate,
  replaceTrialOfUpdate,
} from "../update-trial.ts";

const disk = vi.hoisted((): { killedBefore: "nothing" | "the write" | "the rename" } => ({
  killedBefore: "nothing",
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const dieBefore = (call: typeof disk.killedBefore) => {
    if (disk.killedBefore === call) throw new Error(`The process died before ${call}.`);
  };
  return {
    ...fs,
    writeSync: (file: number, text: string) => {
      dieBefore("the write");
      return fs.writeSync(file, text);
    },
    renameSync: (from: string, to: string) => {
      dieBefore("the rename");
      fs.renameSync(from, to);
    },
  };
});

const LEFT = CommitIdSchema.parse("a".repeat(40));
const TAKEN = CommitIdSchema.parse("b".repeat(40));
const TAKING = {
  folder: "/opt/boros",
  left: LEFT,
  taken: TAKEN,
  limits: { proveWithinMinutes: 15, maxEndsBeforeProof: 2 },
  tablesOfLeft: 14,
};
const GIVEN_UP = {
  ...TAKING,
  judgeBegan: true as const,
  timesStarted: 3,
  endOfLastStart: { how: "it ended with exit code 1", lastPrinted: "no such module\n" },
  givenUp: { why: "It ended 3 times before it proved itself." },
};

let dataDir: string;
let file: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-trial-"));
  file = join(dataDir, "update-trial.json");
});
afterEach(() => {
  disk.killedBefore = "nothing";
  rmSync(dataDir, { recursive: true, force: true });
});

describe("the trial of an update", () => {
  it("is one file of the data folder, which only its owner reads", () => {
    openTrialOfUpdate(dataDir, TAKING);

    expect(UPDATE_TRIAL_FILE).toBe("update-trial.json");
    expect(readdirSync(dataDir)).toEqual(["update-trial.json"]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("opens with what was taken, started no times and with nothing said of an end or of giving it up", () => {
    openTrialOfUpdate(dataDir, TAKING);

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...TAKING, timesStarted: 0 });
    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "open", trial: { ...TAKING, timesStarted: 0 } });
  });

  it.each([
    { proveWithinMinutes: 1, maxEndsBeforeProof: 0 },
    { proveWithinMinutes: 1_440, maxEndsBeforeProof: 10 },
  ])("holds the limits at an end of their range in the policy: %j", (limits) => {
    openTrialOfUpdate(dataDir, { ...TAKING, limits });

    expect(readTrialOfUpdate(dataDir)).toMatchObject({ kind: "open", trial: { limits } });
  });

  it("holds how the last start ended and why it is given up, once they are written", () => {
    openTrialOfUpdate(dataDir, TAKING);
    replaceTrialOfUpdate(dataDir, GIVEN_UP);

    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "open", trial: GIVEN_UP });
  });

  it("holds what became of the store of the version given up, once that is written", () => {
    const trial = { ...GIVEN_UP, givenUp: { why: "It ended.", ofStore: "It is kept aside." } };
    replaceTrialOfUpdate(dataDir, trial);

    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "open", trial });
  });

  it("takes the place of the one before it, of which nothing stays", () => {
    replaceTrialOfUpdate(dataDir, GIVEN_UP);
    openTrialOfUpdate(dataDir, { ...TAKING, left: TAKEN, taken: LEFT });

    const trial = { ...TAKING, left: TAKEN, taken: LEFT, timesStarted: 0 };
    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "open", trial });
    expect(readdirSync(dataDir)).toEqual(["update-trial.json"]);
  });

  it("is none before one is opened and after it is closed, also when it is closed twice", () => {
    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "none" });
    openTrialOfUpdate(dataDir, TAKING);
    closeTrialOfUpdate(dataDir);
    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "none" });
    closeTrialOfUpdate(dataDir);
    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "none" });
  });
});

describe("a trial that an older boros wrote", () => {
  it("is read without the version of the tables and the mark of the judge", () => {
    const { tablesOfLeft: _tables, judgeBegan: _mark, ...older } = GIVEN_UP;
    writeFileSync(file, JSON.stringify(older));

    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "open", trial: older });
  });
});

describe("a process that dies as it writes the trial", () => {
  it.each(["the write", "the rename"] as const)("before %s leaves the old one whole", (call) => {
    replaceTrialOfUpdate(dataDir, GIVEN_UP);
    disk.killedBefore = call;

    expect(() => openTrialOfUpdate(dataDir, TAKING)).toThrow(`The process died before ${call}.`);

    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "open", trial: GIVEN_UP });
  });

  it.each(["the write", "the rename"] as const)("before %s leaves none where there was none", (call) => {
    disk.killedBefore = call;

    expect(() => openTrialOfUpdate(dataDir, TAKING)).toThrow(`The process died before ${call}.`);

    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "none" });
  });
});

describe("a file that does not read as a trial", () => {
  const written = { ...GIVEN_UP };
  const { folder: _folder, ...withoutFolder } = written;
  const { limits: _limits, ...withoutLimits } = written;
  const { timesStarted: _timesStarted, ...withoutStarts } = written;
  it.each<[string, string]>([
    ["is empty", ""],
    ["is half of one", JSON.stringify(written).slice(0, 100)],
    ["is text of another program", "pid: 42\n"],
    ["is JSON of another program", JSON.stringify({ pid: 42, startedAt: "now" })],
    ["names no folder", JSON.stringify(withoutFolder)],
    ["names an empty folder", JSON.stringify({ ...written, folder: "" })],
    ["names a commit left that is none", JSON.stringify({ ...written, left: "main" })],
    ["names a commit taken that is none", JSON.stringify({ ...written, taken: "main" })],
    ["has no limits", JSON.stringify(withoutLimits)],
    ["lacks one limit", JSON.stringify({ ...written, limits: { proveWithinMinutes: 15 } })],
    ["gives no minute", JSON.stringify({ ...written, limits: { ...written.limits, proveWithinMinutes: 0 } })],
    [
      "gives part of a minute",
      JSON.stringify({ ...written, limits: { ...written.limits, proveWithinMinutes: 1.5 } }),
    ],
    [
      "allows less than no end",
      JSON.stringify({ ...written, limits: { ...written.limits, maxEndsBeforeProof: -1 } }),
    ],
    [
      "allows part of an end",
      JSON.stringify({ ...written, limits: { ...written.limits, maxEndsBeforeProof: 0.5 } }),
    ],
    ["names no version of the tables", JSON.stringify({ ...written, tablesOfLeft: 0 })],
    ["names part of a version of the tables", JSON.stringify({ ...written, tablesOfLeft: 1.5 })],
    ["says that no judge began", JSON.stringify({ ...written, judgeBegan: false })],
    ["does not say how often it was started", JSON.stringify(withoutStarts)],
    ["was started less than no times", JSON.stringify({ ...written, timesStarted: -1 })],
    ["was started part of a time", JSON.stringify({ ...written, timesStarted: 0.5 })],
    ["has an end that says nothing", JSON.stringify({ ...written, endOfLastStart: { lastPrinted: "" } })],
    ["has an end of no words", JSON.stringify({ ...written, endOfLastStart: { how: "", lastPrinted: "" } })],
    [
      "has an end without what was printed",
      JSON.stringify({ ...written, endOfLastStart: { how: "it ended with exit code 1" } }),
    ],
    ["is given up for no reason", JSON.stringify({ ...written, givenUp: { why: "" } })],
  ])("is told apart from none, with what it holds, when it %s", (_what, found) => {
    writeFileSync(file, found);

    expect(readTrialOfUpdate(dataDir)).toEqual({ kind: "unreadable", found });
  });

  it("is replaced by the next trial like any other", () => {
    writeFileSync(file, "{");
    openTrialOfUpdate(dataDir, TAKING);

    expect(readTrialOfUpdate(dataDir)).toMatchObject({ kind: "open" });
  });

  it("is not taken for none when the system cannot read it", () => {
    mkdirSync(file);

    expect(() => readTrialOfUpdate(dataDir)).toThrow("EISDIR");
  });
});
