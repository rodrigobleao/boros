import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Closing, giveUpLongWaitsOnClosing, workUntilTold } from "@boros/application";
import {
  type FakeEnding,
  oneStep,
  plan,
  RecordedTroubles,
  stream,
  type TestApplication,
  testApplication,
  waitForEver,
} from "@boros/application/testing";
import { CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { SCHEMA_VERSION, SqliteStore } from "@boros/store-sqlite";
import { rewriteStoreAsOlderBorosLeft } from "@boros/store-sqlite/testing";
import { CLOCK } from "../commands/compose.ts";
import { DATABASE_FILE, FIRST_PASS_FILE } from "../constants.ts";
import { closeTrialOfUpdate, replaceTrialOfUpdate, type TrialOfUpdate } from "../updates/update-trial.ts";
import { waitOnTheClockUntil } from "./clock-wait.ts";

export const ON_TRIAL = CommitIdSchema.parse("b".repeat(40));
const LEFT = CommitIdSchema.parse("a".repeat(40));
export const WAITING_STREAM = StreamIdSchema.parse("waits");

export type HeldBench = {
  readonly dataDir: string;
  readonly run: PromiseWithResolvers<FakeEnding>;
  openTrial(change?: Partial<TrialOfUpdate>): void;
  closeTrial(): void;
  leaveWorkOfOlderBoros(): Promise<TestApplication>;
  openVersionOnTrial(older?: TestApplication): TestApplication & { readonly troubles: RecordedTroubles };
  firstPass(): string | undefined;
  remove(): void;
};

export function openTrialThatHoldsVersion(dataDir: string, change: Partial<TrialOfUpdate> = {}): void {
  replaceTrialOfUpdate(dataDir, {
    folder: "/boros",
    left: LEFT,
    taken: ON_TRIAL,
    limits: { proveWithinMinutes: 15, maxEndsBeforeProof: 2 },
    tablesOfLeft: SCHEMA_VERSION - 1,
    judgeBegan: true,
    timesStarted: 1,
    ...change,
  });
}

const readPending = ({ store }: TestApplication) => store.transaction((tx) => tx.pendingEffects());

async function workUntil(app: TestApplication, holds: () => boolean | Promise<boolean>): Promise<void> {
  const closing = new Closing();
  const working = workUntilTold(giveUpLongWaitsOnClosing(app, closing), {
    before: () => {},
    wait: () => false,
  });
  await waitOnTheClockUntil(holds);
  closing.beginClosing();
  await working;
}

export function openHeldBench(): HeldBench {
  const dataDir = mkdtempSync(join(tmpdir(), "boros-held-"));
  const database = join(dataDir, DATABASE_FILE);
  const firstPassFile = join(dataDir, FIRST_PASS_FILE);
  const run = Promise.withResolvers<FakeEnding>();
  const stores: SqliteStore[] = [];
  return {
    dataDir,
    run,
    openTrial: (change) => openTrialThatHoldsVersion(dataDir, change),
    closeTrial: () => closeTrialOfUpdate(dataDir),
    leaveWorkOfOlderBoros: async () => {
      const store = new SqliteStore(database);
      const older = testApplication({ store, clock: CLOCK });
      older.world.onRun = () => run.promise;
      await plan(older, stream, oneStep);
      await workUntil(older, () => older.world.requests.length === 1);
      await plan(older, WAITING_STREAM, oneStep);
      const runtime = {
        start: waitForEver,
        resume: waitForEver,
        listLostStarts: waitForEver,
        findKeptSession: waitForEver,
      };
      await workUntil({ ...older, runtime }, async () => (await readPending(older)).length === 2);
      store.close();
      rewriteStoreAsOlderBorosLeft(database, 1);
      return older;
    },
    openVersionOnTrial: (older) => {
      const store = new SqliteStore(database);
      stores.push(store);
      const troubles = new RecordedTroubles();
      const startConditions = { borosCommit: ON_TRIAL };
      const fresh = testApplication({ store, clock: CLOCK, troubles, startConditions });
      if (older === undefined) return { ...fresh, troubles };
      return { ...older, store, troubles, startConditions };
    },
    firstPass: () => (existsSync(firstPassFile) ? readFileSync(firstPassFile, "utf8") : undefined),
    remove: () => {
      for (const store of stores) store.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
