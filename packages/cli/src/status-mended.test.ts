import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Application, serviceOf } from "@boros/application";
import {
  handClock,
  historyOf,
  oneStep,
  plan,
  TEST_POLICY,
  TEST_PROJECT,
  testApplication,
} from "@boros/application/testing";
import { InstantSchema, StreamIdSchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { statusWithTroubles } from "./commands.ts";
import { storeClosedAfterTroublesAreRecorded, TroublesSaidOnce } from "./troubles.ts";

const MANY_STREAMS = Array.from({ length: 30 }, (_, index) => StreamIdSchema.parse(`stream-${index + 1}`));
const LAST = StreamIdSchema.parse("stream-30");
const ABOUT = `the log of the stream ${LAST}`;

let folder: string;
let file: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-status-mended-"));
  file = join(folder, "boros.db");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function openBorosOverDatabase() {
  const store = new SqliteStore(file);
  const clock = handClock();
  const troubles = new TroublesSaidOnce(() => {}, { store, clock, policy: TEST_POLICY });
  return testApplication({ store: storeClosedAfterTroublesAreRecorded(store, troubles), clock, troubles });
}

async function lookAtBorosOnce<Seen>(look: (app: Application) => Promise<Seen>): Promise<Seen> {
  const app = openBorosOverDatabase();
  try {
    return await look(app);
  } finally {
    await app.store.close();
  }
}

async function spoilLogOfLastStream(): Promise<void> {
  const app = openBorosOverDatabase();
  for (const each of MANY_STREAMS) await plan(app, each, oneStep);
  const [planned] = await historyOf(app, LAST);
  await app.store.close();
  const db = new DatabaseSync(file);
  db.prepare(
    "insert into events (stream, sequence, organization, project, meta, body) values (?, 2, ?, ?, ?, ?)",
  ).run(
    LAST,
    TEST_PROJECT.organization,
    TEST_PROJECT.id,
    JSON.stringify({ ...planned?.meta, id: "past-boros", sequence: 2 }),
    "{ this is cut sho",
  );
  db.close();
}

function mendLogOfLastStream(): void {
  const db = new DatabaseSync(file);
  db.prepare("delete from events where stream = ? and sequence = 2").run(LAST);
  db.close();
}

const countTroublesInStatus = async (app: Application) =>
  (await statusWithTroubles(app, TEST_PROJECT)).filter((line) => line.startsWith(`  ${ABOUT}: `)).length;
const countTroublesInService = async (app: Application) =>
  (await serviceOf(app, { version: "0.5.0-test", since: InstantSchema.parse(0) }, 1)).troubles.filter(
    ({ about }) => about === ABOUT,
  ).length;

describe("the log of the last of many streams, once it cannot be read and once it is mended", () => {
  it.each([
    ["boros status", countTroublesInStatus],
    ["what a boros that serves says of itself", countTroublesInService],
  ])("is shown as it was just read by %s", async (_what, shown) => {
    await spoilLogOfLastStream();
    expect(await lookAtBorosOnce(shown)).toBe(1);
    mendLogOfLastStream();
    expect(await lookAtBorosOnce(shown)).toBe(0);
  });
});
