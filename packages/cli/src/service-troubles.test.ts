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
const data = () => join(bench.folder, "data");
/** The version of the tables before the troubles were kept, and one that no boros knows yet. */
const BEFORE_THE_TROUBLES = 6;
const NEWER_VERSION = 99;
const RUNNING = { print: { code: 0, out: "state = running\npid = 4242" } };

/** The instant of the bench as status prints it, so many milliseconds after it starts. */
const shown = (afterMs: number) => new Date(BENCH_START_MS + afterMs).toISOString();

/** Tells troubles in the installation of the data folder, as a boros that works there would, at the time of the bench. */
async function told(about: string, wrong: readonly string[]): Promise<void> {
  mkdirSync(data(), { recursive: true });
  const store = new SqliteStore(join(data(), DATABASE_FILE));
  try {
    await recordTelling({ store, clock: bench.clock, policy: settingsFrom({}).policy }, about, wrong);
  } finally {
    store.close();
  }
}

/** What status says, with launchctl answering as given. */
function status(answers = {}, settings = {}): string[] {
  bench.said = [];
  expect(bench.run("status", settings, answers)).toBe(EXIT_OK);
  return bench.said;
}

/** A database that another boros left in the data folder, at a version of its tables and holding nothing. */
function leftAt(version: number): string {
  mkdirSync(data(), { recursive: true });
  const file = join(data(), DATABASE_FILE);
  const database = new DatabaseSync(file);
  database.exec(`pragma user_version = ${version}`);
  database.close();
  return file;
}

/** Every file of the data folder, with what it holds. */
const contents = () => readdirSync(data()).map((name) => [name, readFileSync(join(data(), name))]);

describe("service status, over an installation with open troubles", () => {
  it("says them after how the service runs, the one told first first, also when it is not installed", async () => {
    await told("what is asked of the project shop", ["GitHub answered 401."]);
    bench.clock.advance(60_000);
    await told("the quota of claude", ["Claude Code is not signed in."]);
    bench.clock.advance(60_000);

    const troubles = [
      "2 open troubles, the oldest first:",
      `  what is asked of the project shop: GitHub answered 401. (first told ${shown(0)}, last told ${shown(0)})`,
      `  the quota of claude: Claude Code is not signed in. (first told ${shown(60_000)}, last told ${shown(60_000)})`,
    ];
    expect(status()).toEqual(["the service is not installed", ...troubles]);
    bench.run("install");
    expect(status(RUNNING)).toEqual([
      "the service is installed and running",
      "pid: 4242",
      "running for 5 minutes",
      `log: ${join(data(), SERVICE_LOG_FILE)}`,
      ...troubles,
    ]);
  });

  it("says none that is over, by being told with nothing wrong or by the days of the policy it was given", async () => {
    await told("what is asked of the project shop", ["GitHub answered 401."]);
    await told("the quota of claude", ["Claude Code is not signed in."]);
    await told("the quota of claude", []);
    bench.clock.advance(2 * MS_PER_DAY);

    expect(status()).toEqual([
      "the service is not installed",
      "1 open trouble, the oldest first:",
      `  what is asked of the project shop: GitHub answered 401. (first told ${shown(0)}, last told ${shown(0)})`,
    ]);
    const policyFile = join(bench.folder, "policy.yaml");
    writeFileSync(policyFile, "troubles:\n  forgetAfterDays: 1\n");
    expect(status({}, { policyFile })).toEqual(["the service is not installed"]);
  });

  it("says what it said before when nothing is open, and reads the policy of the data folder when given none", async () => {
    await told("the quota of claude", ["Claude Code is not signed in."]);
    await told("the quota of claude", []);
    expect(status()).toEqual(["the service is not installed"]);

    await told("the quota of claude", ["Claude Code is not signed in."]);
    writeFileSync(join(data(), "policy.yaml"), "troubles:\n  forgetAfterDays: 1\n");
    bench.clock.advance(MS_PER_DAY);
    expect(status()).toEqual(["the service is not installed"]);
  });

  it("changes nothing in the data folder: no copy, no journal, not the version of its tables", async () => {
    await told("the quota of claude", ["Claude Code is not signed in."]);
    const before = contents();
    expect(status()).toHaveLength(3);
    expect(contents()).toEqual(before);
  });

  it("says nothing more over the database of an older boros, which keeps no troubles, and leaves it as it was", () => {
    leftAt(BEFORE_THE_TROUBLES);
    const before = contents();
    expect(status()).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([]);
    expect(contents()).toEqual(before);
  });

  it("says why it does not read the troubles of a newer boros, and still ends well, changing nothing", () => {
    leftAt(NEWER_VERSION);
    const before = contents();
    expect(status()).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([
      `boros: the troubles kept in ${data()} are not read: its database is at version ${NEWER_VERSION}, which a newer boros made`,
    ]);
    expect(contents()).toEqual(before);
  });

  it("says why it could not read the troubles under a policy that does not parse, and still ends well", async () => {
    const policyFile = join(bench.folder, "policy.yaml");
    writeFileSync(policyFile, "troubles: [\n");
    // An installation that keeps no trouble needs no policy to say which are open, and reads none.
    await told("the quota of claude", ["Claude Code is not signed in."]);
    await told("the quota of claude", []);
    expect(status({}, { policyFile })).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([]);

    await told("the quota of claude", ["Claude Code is not signed in."]);
    expect(status({}, { policyFile })).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([
      expect.stringMatching(new RegExp(`^boros: the troubles kept in ${data()} could not be read: .+`)),
    ]);
  });

  it("says why it could not read a file that is no database, and still ends well", () => {
    mkdirSync(data());
    writeFileSync(join(data(), DATABASE_FILE), "not a database");
    expect(status()).toEqual(["the service is not installed"]);
    expect(bench.complained).toEqual([
      expect.stringMatching(new RegExp(`^boros: the troubles kept in ${data()} could not be read: .+`)),
    ]);
  });

  it("says what it said before, and makes nothing, where the data folder holds no installation", () => {
    expect(status()).toEqual(["the service is not installed"]);
    expect(existsSync(data())).toBe(false);
    mkdirSync(data());
    expect(status()).toEqual(["the service is not installed"]);
    expect(existsSync(join(data(), DATABASE_FILE))).toBe(false);
    // A folder that holds no installation is no trouble to read: nothing is said of it.
    expect(bench.complained).toEqual([]);
  });
});
