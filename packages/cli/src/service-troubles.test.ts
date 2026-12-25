import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { recordTelling } from "@boros/application";
import { MS_PER_DAY } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { describe, expect, it } from "vitest";
import { DATABASE_FILE, EXIT_OK } from "./constants.ts";
import { SERVICE_LOG_FILE } from "./service.ts";
import { settingsFrom } from "./settings.ts";
import { BENCH_START_MS, serviceBench } from "./testing/service-bench.ts";

const bench = serviceBench();
const dataFolder = () => join(bench.folder, "data");
const BEFORE_THE_TROUBLES = 7;
const NEWER_VERSION = 99;
const RUNNING = { print: { code: 0, out: "state = running\npid = 4242" } };

const printedInstantAfterStart = (afterMs: number) => new Date(BENCH_START_MS + afterMs).toISOString();

async function recordTellingInDataFolder(about: string, wrong: readonly string[]): Promise<void> {
  mkdirSync(dataFolder(), { recursive: true });
  const store = new SqliteStore(join(dataFolder(), DATABASE_FILE));
  try {
    await recordTelling({ store, clock: bench.clock, policy: settingsFrom({}).policy }, about, wrong);
  } finally {
    store.close();
  }
}

function linesOfServiceStatus(answers = {}, settings = {}): string[] {
  bench.said = [];
  expect(bench.run("status", settings, answers)).toBe(EXIT_OK);
  return bench.said;
}

function leaveDatabaseAtVersion(version: number): string {
  mkdirSync(dataFolder(), { recursive: true });
  const file = join(dataFolder(), DATABASE_FILE);
  const database = new DatabaseSync(file);
  database.exec(`pragma user_version = ${version}`);
  database.close();
  return file;
}

const contentsOfDataFolder = () =>
  readdirSync(dataFolder()).map((name) => [name, readFileSync(join(dataFolder(), name))]);

describe("service status, over an installation with open troubles", () => {
  it("says them after how the service runs, the one told first first, also when it is not installed", async () => {
    await recordTellingInDataFolder("what is asked of the project shop", ["GitHub answered 401."]);
    bench.clock.advance(60_000);
    await recordTellingInDataFolder("the quota of claude", ["Claude Code is not signed in."]);
    bench.clock.advance(60_000);

    const troubles = [
      "2 open troubles, the oldest first:",
      `  what is asked of the project shop: GitHub answered 401. (first told ${printedInstantAfterStart(0)}, last told ${printedInstantAfterStart(0)})`,
      `  the quota of claude: Claude Code is not signed in. (first told ${printedInstantAfterStart(60_000)}, last told ${printedInstantAfterStart(60_000)})`,
    ];
    expect(linesOfServiceStatus()).toEqual(["the service is not installed", ...troubles]);
    bench.run("install");
    expect(linesOfServiceStatus(RUNNING)).toEqual([
      "the service is installed and running",
      "pid: 4242",
      "running for 5 minutes",
      `log: ${join(dataFolder(), SERVICE_LOG_FILE)}`,
      ...troubles,
    ]);
  });

  it("says none that is over, by being told with nothing wrong or by the days of the policy it was given", async () => {
    await recordTellingInDataFolder("what is asked of the project shop", ["GitHub answered 401."]);
    await recordTellingInDataFolder("the quota of claude", ["Claude Code is not signed in."]);
    await recordTellingInDataFolder("the quota of claude", []);
    bench.clock.advance(2 * MS_PER_DAY);

    expect(linesOfServiceStatus()).toEqual([
      "the service is not installed",
      "1 open trouble, the oldest first:",
      `  what is asked of the project shop: GitHub answered 401. (first told ${printedInstantAfterStart(0)}, last told ${printedInstantAfterStart(0)})`,
    ]);
    const policyFile = join(bench.folder, "policy.yaml");
    writeFileSync(policyFile, "troubles:\n  forgetAfterDays: 1\n");
    expect(linesOfServiceStatus({}, { policyFile })).toEqual(["the service is not installed"]);
  });

  it("says what it said before when nothing is open, and reads the policy of the data folder when given none", async () => {
    await recordTellingInDataFolder("the quota of claude", ["Claude Code is not signed in."]);
    await recordTellingInDataFolder("the quota of claude", []);
    expect(linesOfServiceStatus()).toEqual(["the service is not installed"]);

    await recordTellingInDataFolder("the quota of claude", ["Claude Code is not signed in."]);
    writeFileSync(join(dataFolder(), "policy.yaml"), "troubles:\n  forgetAfterDays: 1\n");
    bench.clock.advance(MS_PER_DAY);
    expect(linesOfServiceStatus()).toEqual(["the service is not installed"]);
  });

  it("changes nothing in the data folder: no copy, no journal, not the version of its tables", async () => {
    await recordTellingInDataFolder("the quota of claude", ["Claude Code is not signed in."]);
    const before = contentsOfDataFolder();
    expect(linesOfServiceStatus()).toHaveLength(3);
    expect(contentsOfDataFolder()).toEqual(before);
  });

  it("says nothing more over the database of an older boros, which keeps no troubles, and leaves it as it was", () => {
    leaveDatabaseAtVersion(BEFORE_THE_TROUBLES);
    const before = contentsOfDataFolder();
    expect(linesOfServiceStatus()).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([]);
    expect(contentsOfDataFolder()).toEqual(before);
  });

  it("says why it does not read the troubles of a newer boros, and still ends well, changing nothing", () => {
    leaveDatabaseAtVersion(NEWER_VERSION);
    const before = contentsOfDataFolder();
    expect(linesOfServiceStatus()).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([
      `boros: the troubles kept in ${dataFolder()} are not read: its database is at version ${NEWER_VERSION}, which a newer boros made`,
    ]);
    expect(contentsOfDataFolder()).toEqual(before);
  });

  it("says why it could not read the troubles under a policy that does not parse, and still ends well", async () => {
    const policyFile = join(bench.folder, "policy.yaml");
    writeFileSync(policyFile, "troubles: [\n");
    await recordTellingInDataFolder("the quota of claude", ["Claude Code is not signed in."]);
    await recordTellingInDataFolder("the quota of claude", []);
    expect(linesOfServiceStatus({}, { policyFile })).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([]);

    await recordTellingInDataFolder("the quota of claude", ["Claude Code is not signed in."]);
    expect(linesOfServiceStatus({}, { policyFile })).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([
      expect.stringMatching(new RegExp(`^boros: the troubles kept in ${dataFolder()} could not be read: .+`)),
    ]);
  });

  it("says why it could not read a file that is no database, and still ends well", () => {
    mkdirSync(dataFolder());
    writeFileSync(join(dataFolder(), DATABASE_FILE), "not a database");
    expect(linesOfServiceStatus()).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([
      expect.stringMatching(new RegExp(`^boros: the troubles kept in ${dataFolder()} could not be read: .+`)),
    ]);
  });

  it("says what it said before, and makes nothing, where the data folder holds no installation", () => {
    expect(linesOfServiceStatus()).toEqual(["the service is not installed"]);
    expect(existsSync(dataFolder())).toBe(false);
    mkdirSync(dataFolder());
    expect(linesOfServiceStatus()).toEqual(["the service is not installed"]);
    expect(existsSync(join(dataFolder(), DATABASE_FILE))).toBe(false);
    expect(bench.complained).toEqual([]);
  });
});
