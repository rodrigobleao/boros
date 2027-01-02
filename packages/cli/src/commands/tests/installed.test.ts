import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../constants.ts";
import { Opening, READ_OR_STEER_COMMANDS, STARTING_COMMANDS } from "../installed.ts";

const READ_OR_STEER = [
  "status",
  "report",
  "summary",
  "history",
  "issues",
  "quota",
  "cancel",
  "resume",
  "authorize",
  "stop",
  "drain",
  "pause",
  "go",
  "put-back",
  "backup",
];
const STARTING = ["submit", "run", "serve"];

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-installed-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** An opening whose application only notes what is done with it, in one list with what is said. */
function openingOf(command: string, dataDir: string, make?: () => void) {
  const log: string[] = [];
  const opening = new Opening(
    command,
    dataDir,
    () => {
      make?.();
      log.push("made");
      return { store: { close: () => log.push("closed") } };
    },
    (line) => log.push(line),
  );
  return { opening, log };
}

const refusal = (dataDir: string) =>
  `${dataDir} holds no boros database; name the folder of the installation with --data <folder>`;
const started = (dataDir: string) => `boros: a new installation was started at ${dataDir}\n`;

/** A data folder that holds a database, as far as a look at it can tell. */
function installed(name: string): string {
  const dataDir = join(root, name);
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, DATABASE_FILE), "");
  return dataDir;
}

describe("the opening of the installation of a command", () => {
  it("names the commands that only read or steer, and those that start an installation", () => {
    expect([...READ_OR_STEER_COMMANDS].sort()).toEqual([...READ_OR_STEER].sort());
    expect([...STARTING_COMMANDS].sort()).toEqual([...STARTING].sort());
  });

  it("refuses a missing folder to each command that only reads or steers, and makes nothing", async () => {
    const dataDir = join(root, "nowhere");
    for (const command of READ_OR_STEER) {
      const { opening, log } = openingOf(command, dataDir);
      expect(() => opening.open(), command).toThrow(refusal(dataDir));
      expect(() => opening.check(), command).toThrow(refusal(dataDir));
      await opening.close();
      expect(log, command).toEqual([]);
    }
    expect(existsSync(dataDir)).toBe(false);
  });

  it("refuses a folder that is there and holds no database, and leaves it empty", () => {
    const dataDir = join(root, "empty");
    mkdirSync(dataDir);
    const { opening, log } = openingOf("status", dataDir);
    expect(() => opening.open()).toThrow(refusal(dataDir));
    expect(log).toEqual([]);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("starts an installation where there is none, and says so once it is made, and only once", async () => {
    const dataDir = join(root, "new");
    for (const command of STARTING) {
      const { opening, log } = openingOf(command, dataDir);
      expect(opening.check(), command).toBe(true);
      expect(log, command).toEqual([]);
      expect(opening.open(), command).toBe(opening.open());
      await opening.close();
      expect(log, command).toEqual(["made", started(dataDir), "closed"]);
    }
  });

  it("says nothing of a new installation when making it failed", () => {
    const dataDir = join(root, "new");
    const { opening, log } = openingOf("submit", dataDir, () => {
      throw new Error("The policy file is wrong.");
    });
    expect(() => opening.open()).toThrow("The policy file is wrong.");
    expect(log).toEqual([]);
  });

  it("opens a folder that holds a database for every command, and says nothing", async () => {
    const dataDir = installed("installed");
    for (const command of [...READ_OR_STEER, ...STARTING, "rehearse"]) {
      const { opening, log } = openingOf(command, dataDir);
      expect(opening.check(), command).toBe(false);
      opening.open();
      await opening.close();
      expect(log, command).toEqual(["made", "closed"]);
    }
  });

  it("leaves the other commands as they were, without a word, where there is no database", () => {
    const { opening, log } = openingOf("rehearse", join(root, "nowhere"));
    expect(opening.check()).toBe(false);
    opening.open();
    expect(log).toEqual(["made"]);
  });

  it("closes nothing when nothing was opened", async () => {
    const { opening, log } = openingOf("submit", installed("unopened"));
    await opening.close();
    expect(log).toEqual([]);
  });
});
