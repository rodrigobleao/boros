import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { oneStep, plan, testApplication } from "@boros/application/testing";
import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { openStoreOfNewerBoros } from "@boros/store-sqlite/testing";
import { DATABASE_FILE } from "../constants.ts";
import { REAL_JUDGE } from "./launched-trial.ts";
import type { StandIn, TrialBench } from "./trial-bench.ts";

const { resolve } = createRequire(import.meta.url);
const urlOf = (specifier: string) => JSON.stringify(pathToFileURL(resolve(specifier)).href);
const STORE = urlOf("@boros/store-sqlite");
const NEWER_STORE = urlOf("@boros/store-sqlite/testing");

export const ONE_CHANGE = ["create table shelves (name text not null) strict;"];
export const TWO_CHANGES = [...ONE_CHANGE, "alter table shelves add column place integer;"];
export const ASKED_BEFORE = StreamIdSchema.parse("asked-before");
export const ASKED_DURING_TRIAL = StreamIdSchema.parse("asked-during-the-trial");
export const PREVIOUS_SERVES = "the previous version serves";

export const DOCTOR_OF_DATABASE = `
  const { DatabaseCheckup } = await import(${STORE});
  const findings = await new DatabaseCheckup(flags[2] + "/boros.db").examine();
  console.log(JSON.stringify({ findings }));
  process.exitCode = findings.some(({ status }) => status === "wrong") ? 1 : 0;`;

const READS_EVERY_STREAM = `
  const { SqliteStore } = await import(${STORE});
  const store = new SqliteStore(flags[1] + "/boros.db");
  console.log("streams: " + (await store.transaction((tx) => tx.streams())).join(", "));
  store.close();
  console.log("${PREVIOUS_SERVES}");`;

export const PREVIOUS_VERSION: StandIn = {
  serve: READS_EVERY_STREAM,
  doctor: DOCTOR_OF_DATABASE,
  judge: REAL_JUDGE,
};

export function scriptThatChangesTables(changes: readonly string[]): string {
  return `
  const { openStoreOfNewerBoros } = await import(${NEWER_STORE});
  const store = openStoreOfNewerBoros(flags[1] + "/boros.db", ${JSON.stringify(changes)});`;
}

export const databaseOf = ({ dataDir }: TrialBench) => join(dataDir, DATABASE_FILE);
export const givenUpOf = (bench: TrialBench) => `${databaseOf(bench)}.given-up`;
export const copyOf = (bench: TrialBench, changes = TWO_CHANGES) =>
  `${databaseOf(bench)}.before-version-${SCHEMA_VERSION + changes.length}`;
export const hasStoreGivenUp = (bench: TrialBench) => existsSync(givenUpOf(bench));

export async function askFor(stream: StreamId, store: ReturnType<TrialBench["openStore"]>): Promise<void> {
  try {
    await plan(testApplication({ store }), stream, oneStep);
  } finally {
    store.close();
  }
}

export const openChangedStore = (bench: TrialBench, changes = TWO_CHANGES) =>
  openStoreOfNewerBoros(databaseOf(bench), changes);

export async function readStreamsAndClose(store: ReturnType<TrialBench["openStore"]>): Promise<StreamId[]> {
  try {
    return await store.transaction((tx) => tx.streams());
  } finally {
    store.close();
  }
}
