import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  oneStep,
  plan,
  statusOf,
  TEST_POLICY,
  type TestApplication,
  tell as tellAsOwner,
  testApplication,
  waitForEver,
} from "@boros/application/testing";
import { CommitIdSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { SCHEMA_VERSION, SqliteStore } from "@boros/store-sqlite";
import { rewriteStoreAsOlderBorosLeft } from "@boros/store-sqlite/testing";
import { describe, expect, it, vi } from "vitest";
import { USAGE } from "../../constants.ts";
import {
  type CommandLineBench,
  ENDED_BADLY,
  ENDED_WELL,
  useCommandLineBench,
} from "../../testing/command-line-bench.ts";
import { ON_TRIAL, openTrialThatHoldsVersion } from "../../testing/held-bench.ts";
import { closeTrialOfUpdate } from "../../updates/update-trial.ts";
import type { PartsOfCommandLine } from "../command-table.ts";
import { submit, tell, workUntilToldToStop } from "../commands.ts";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "Tue Dec 29 05:42:53 2026",
}));

const benchOfTest = useCommandLineBench();

const REFUSED = {
  ...ENDED_BADLY,
  errorOutput:
    "boros: the version just taken, commit bbbbbbbbbb, is still proving itself: nothing was recorded, and no work was started or ended; ask again in some minutes, or, when no service runs any more, end the trial with boros service install\n",
};

const NEW_STREAM = StreamIdSchema.parse("asked-during-the-trial");
const WAITING = StreamIdSchema.parse("waiting");
const CANCELLED = StreamIdSchema.parse("cancelled");
const ABOVE_AUTONOMY = StreamIdSchema.parse("above-autonomy");

const WORDS_OF_REFUSED: ReadonlyMap<string, readonly string[]> = new Map([
  ["submit", ["submit", "request.json"]],
  ["cancel", ["cancel", WAITING]],
  ["resume", ["resume", CANCELLED]],
  ["authorize", ["authorize", ABOVE_AUTONOMY]],
  ["run", ["run"]],
  ["drain", ["drain"]],
  ["pause", ["pause"]],
  ["go", ["go"]],
]);

const WORDS_OF_CARRIED_OUT: ReadonlyMap<string, readonly string[]> = new Map([
  ["status", ["status"]],
  ["report", ["report"]],
  ["summary", ["summary"]],
  ["history", ["history", "books"]],
  ["issues", ["issues"]],
  ["stop", ["stop"]],
  ["quota", ["quota"]],
  ["doctor", ["doctor"]],
  ["serve", ["serve"]],
  ["put-back", ["put-back"]],
  ["backup", ["backup", "out"]],
  ["rehearse", ["rehearse", "out"]],
  ["restore", ["restore", "out"]],
  ["init", ["init"]],
  ["service", ["service", "status"]],
  ["token", ["token", "--name", "ana"]],
]);

function listCommandsOfUsage(): string[] {
  const [commands = ""] = USAGE.split("  A project file is");
  return [...new Set([...commands.matchAll(/^ {2}([a-z][a-z-]*)/gm)].map(([, name]) => String(name)))];
}

function writeRequestAndNameIt(bench: CommandLineBench, words: readonly string[]): string[] {
  const request = bench.write("request.json", { stream: NEW_STREAM, intent: "Sell books.", steps: oneStep });
  return [...words.map((word) => (word === "request.json" ? request : word)), ...bench.ofShop];
}

const ofVersionOnTrial: Partial<PartsOfCommandLine> = { commitOf: () => ON_TRIAL };

describe("every command of boros, while the version just taken is held by its trial", () => {
  it("is known here to be refused or carried out, each one that the usage names", () => {
    const known = [...WORDS_OF_REFUSED.keys(), ...WORDS_OF_CARRIED_OUT.keys()];
    expect(listCommandsOfUsage().sort()).toEqual(known.sort());
  });

  it.each([...WORDS_OF_REFUSED])("%s is refused, and opens no installation", async (_name, words) => {
    const bench = benchOfTest();
    openTrialThatHoldsVersion(bench.dataDir);

    expect(await bench.carryOut(writeRequestAndNameIt(bench, words), ofVersionOnTrial)).toEqual(REFUSED);
    expect(bench.calls).toEqual([]);
  });

  it.each([...WORDS_OF_CARRIED_OUT])("%s does what it does without a trial", async (_name, words) => {
    const bench = benchOfTest();
    const carryOut = async () => {
      const done = await bench.carryOut([...words, ...bench.ofShop], ofVersionOnTrial);
      return { done, called: bench.calls.splice(0).map(([part]) => part) };
    };
    const withoutTrial = await carryOut();
    openTrialThatHoldsVersion(bench.dataDir);

    expect(await carryOut()).toEqual(withoutTrial);
    expect(withoutTrial.called).not.toEqual([]);
  });
});

describe.each([...WORDS_OF_REFUSED])("boros %s", (_name, words) => {
  it.each([
    ["an update that changed no table", { tablesOfLeft: SCHEMA_VERSION }],
    ["an update that no judge began on", { judgeBegan: undefined }],
    ["another commit", { taken: CommitIdSchema.parse("c".repeat(40)) }],
  ])("is carried out during the trial of %s", async (_what, change) => {
    const bench = benchOfTest();
    openTrialThatHoldsVersion(bench.dataDir, change);

    expect(await bench.carryOut(writeRequestAndNameIt(bench, words), ofVersionOnTrial)).toEqual(ENDED_WELL);
    expect(bench.calls.map(([part]) => part)).toContain("compose");
  });

  it("fails, and opens no installation, when whether there is a trial cannot be read", async () => {
    const bench = benchOfTest();
    mkdirSync(join(bench.dataDir, "update-trial.json"));

    const done = await bench.carryOut(writeRequestAndNameIt(bench, words), ofVersionOnTrial);

    expect(done).toEqual({ ...ENDED_BADLY, errorOutput: expect.any(String) });
    expect(done.errorOutput).toContain(
      `boros: Whether this version is on trial cannot be read in the data folder ${bench.dataDir}: `,
    );
    expect(bench.calls).toEqual([]);
  });
});

async function leaveStreamsOfOlderBoros(database: string): Promise<TestApplication> {
  const store = new SqliteStore(database);
  const policy = PolicySchema.parse({
    ...TEST_POLICY,
    routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
  });
  const older = testApplication({ store, policy });
  older.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
  await plan(older, ABOVE_AUTONOMY, oneStep);
  await workUntilToldToStop(older, join(database, ".."), false, waitForEver());
  older.world.onChange = () => ({ paths: ["books.ts"], lines: 1 });
  await plan(older, CANCELLED, oneStep);
  await tellAsOwner(older, CANCELLED, { type: "CancelStream" });
  await plan(older, WAITING, oneStep);
  store.close();
  rewriteStoreAsOlderBorosLeft(database, 1);
  return older;
}

function readFilesIn(dataDir: string): Map<string, Buffer> {
  return new Map(
    readdirSync(dataDir)
      .sort()
      .map((name) => [name, readFileSync(join(dataDir, name))]),
  );
}

async function readStatuses(older: TestApplication, database: string) {
  const store = new SqliteStore(database);
  const app = { ...older, store };
  try {
    return {
      [NEW_STREAM]: (await statusOf(app, NEW_STREAM)).status,
      [WAITING]: (await statusOf(app, WAITING)).status,
      [CANCELLED]: (await statusOf(app, CANCELLED)).status,
      [ABOVE_AUTONOMY]: (await statusOf(app, ABOVE_AUTONOMY)).status,
    };
  } finally {
    store.close();
  }
}

const AS_LEFT = {
  [NEW_STREAM]: "absent",
  [WAITING]: "ready",
  [CANCELLED]: "parked",
  [ABOVE_AUTONOMY]: "parked",
};

describe("a command that the trial holds back, over the store of the version before", () => {
  it.each([
    ["submit", { [NEW_STREAM]: "ready" }],
    ["cancel", { [WAITING]: "parked" }],
    ["resume", { [CANCELLED]: "ready" }],
    ["authorize", { [ABOVE_AUTONOMY]: "integrating" }],
    ["run", { [WAITING]: "merged" }],
  ])("%s leaves the store as it was, and is accepted once the trial is closed", async (name, changed) => {
    const bench = benchOfTest();
    const database = join(bench.dataDir, "boros.db");
    const older = await leaveStreamsOfOlderBoros(database);
    openTrialThatHoldsVersion(bench.dataDir);
    const filesBefore = readFilesIn(bench.dataDir);
    const workBefore = [...older.world.log];
    const words = writeRequestAndNameIt(bench, WORDS_OF_REFUSED.get(name) ?? []);
    const parts: Partial<PartsOfCommandLine> = {
      ...ofVersionOnTrial,
      compose: () => ({ ...older, store: new SqliteStore(database) }),
      submit,
      tell,
      waitForSignalToStop: waitForEver,
      workUntilToldToStop,
    };

    expect(await bench.carryOut(words, parts)).toEqual(REFUSED);
    expect(readFilesIn(bench.dataDir)).toEqual(filesBefore);
    expect(older.world.log).toEqual(workBefore);

    closeTrialOfUpdate(bench.dataDir);
    expect(await bench.carryOut(words, parts)).toEqual(ENDED_WELL);
    expect(await readStatuses(older, database)).toEqual({ ...AS_LEFT, ...changed });
  });
});
