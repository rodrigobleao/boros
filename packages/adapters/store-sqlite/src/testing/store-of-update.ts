import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, linkSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { MoveOfRuntime, RefusedUpdate, StoredEvent } from "@boros/application";
import { CommitIdSchema, EventMetaSchema, InstantSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { expect } from "vitest";
import { SCHEMA_VERSION } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";
import { openStoreOfNewerBoros } from "./newer-boros.ts";

export const TWO_CHANGES = [
  "create table shelves (name text not null) strict;",
  "alter table shelves add column place integer;",
];
export const NEWER_VERSION = SCHEMA_VERSION + 2;

const EARLIER = CommitIdSchema.parse("a".repeat(40));
export const LEFT = CommitIdSchema.parse("b".repeat(40));
export const TAKEN = CommitIdSchema.parse("c".repeat(40));
export const MOVE: MoveOfRuntime = {
  kind: "runtimeMoved",
  left: LEFT,
  taken: TAKEN,
  at: InstantSchema.parse(20),
};
export const EARLIER_MOVE: MoveOfRuntime = {
  kind: "runtimeMoved",
  left: EARLIER,
  taken: LEFT,
  at: InstantSchema.parse(10),
};
export const REFUSAL: RefusedUpdate = {
  kind: "updateRefused",
  running: LEFT,
  tried: TAKEN,
  stage: "trial",
  said: "it did not prove itself",
  at: InstantSchema.parse(30),
};

export const KEPT = StreamIdSchema.parse("kept");
export const DURING_TRIAL = StreamIdSchema.parse("during-the-trial");

export const copyOf = (file: string, version = NEWER_VERSION) => `${file}.before-version-${version}`;
export const givenUpOf = (file: string) => `${file}.given-up`;

function openedEvent(stream: StreamId): StoredEvent {
  const meta = EventMetaSchema.parse({
    id: `${stream}-1`,
    organization: "acme",
    project: "shop",
    actor: { kind: "person", id: "ana" },
    stream,
    sequence: 1,
    causedBy: "command-1",
    occurredAt: 1,
  });
  return { meta, body: { type: "StreamOpened", intent: "Sell books." } };
}

export async function openStreamIn(store: SqliteStore, stream: StreamId): Promise<void> {
  await store.transaction((tx) => tx.append([openedEvent(stream)]));
}

export async function writeStoreOfEarlierVersion(file: string, moves = [EARLIER_MOVE, MOVE]): Promise<void> {
  const store = new SqliteStore(file);
  await openStreamIn(store, KEPT);
  for (const move of moves) await store.transaction((tx) => tx.recordInstallation(move));
  store.close();
}

export async function writeStoreOfFailedVersion(file: string): Promise<void> {
  await writeStoreOfEarlierVersion(file);
  const store = openStoreOfNewerBoros(file, TWO_CHANGES);
  await openStreamIn(store, DURING_TRIAL);
  store.close();
}

export async function readWhole(store: SqliteStore) {
  const read = await store.transaction(async (tx) => {
    const streams = await tx.streams();
    const events = await Promise.all(streams.map(async (stream) => (await tx.eventsOf(stream)).length));
    return { streams, events, records: await tx.installationRecords() };
  });
  store.close();
  return read;
}

export function inDatabase<Value>(file: string, look: (database: DatabaseSync) => Value): Value {
  const database = new DatabaseSync(file);
  try {
    return look(database);
  } finally {
    database.close();
  }
}

export function killProcessAfterWriting(file: string, stream: StreamId): void {
  const [bench, newer] = [import.meta.url, pathToFileURL(`${import.meta.dirname}/newer-boros.ts`).href];
  const program = `
    import { openStreamIn, TWO_CHANGES } from ${JSON.stringify(bench)};
    import { openStoreOfNewerBoros } from ${JSON.stringify(newer)};
    const [file, stream] = process.argv.slice(1);
    await openStreamIn(openStoreOfNewerBoros(file, TWO_CHANGES), stream);
    process.kill(process.pid, "SIGKILL");
  `;
  const { signal, stderr } = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", program, file, stream],
    { encoding: "utf8" },
  );
  if (signal !== "SIGKILL") throw new Error(`The process was not killed: ${stderr}`);
}

export const versionOf = (file: string) =>
  inDatabase(file, (database) => database.prepare("pragma user_version").get()?.["user_version"]);
export const namesBeside = (file: string) => readdirSync(dirname(file)).sort();
export const NAMES_ONCE_IN_PLACE = ["boros.db", "boros.db.given-up"];

export async function expectEarlierVersionWorksWhole(file: string): Promise<void> {
  expect(namesBeside(file)).toEqual(NAMES_ONCE_IN_PLACE);
  expect([versionOf(file), versionOf(givenUpOf(file))]).toEqual([SCHEMA_VERSION, NEWER_VERSION]);
  const check = inDatabase(file, (database) => database.prepare("pragma quick_check").all());
  expect(check).toEqual([{ quick_check: "ok" }]);
  expect(await readWhole(new SqliteStore(file))).toEqual({
    streams: [KEPT],
    events: [1],
    records: [EARLIER_MOVE, MOVE, REFUSAL],
  });
  const { streams } = await readWhole(openStoreOfNewerBoros(givenUpOf(file), TWO_CHANGES));
  expect(streams).toEqual([KEPT, DURING_TRIAL]);
}

export function copyFilesLeftByDeath(file: string, left: string): string {
  for (const name of namesBeside(file)) copyFileSync(join(dirname(file), name), join(dirname(left), name));
  if (existsSync(givenUpOf(file)) && statSync(givenUpOf(file)).ino === statSync(file).ino) {
    rmSync(givenUpOf(left));
    linkSync(left, givenUpOf(left));
  }
  return left;
}
