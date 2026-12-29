import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkStore } from "@boros/application";
import {
  FakeChecks,
  oneStep,
  PROJECT_CHECKED_ONCE_WHOLE,
  plan,
  RecordedTroubles,
  stream,
  type TestApplication,
  testApplication,
} from "@boros/application/testing";
import { SqliteStore } from "@boros/store-sqlite";
import { expect } from "vitest";
import { CLOCK } from "../commands/compose.ts";
import { DATABASE_FILE, LOCK_FILE } from "../constants.ts";
import type { Serving } from "../service/serve.ts";
import { waitOnTheClockUntil } from "./clock-wait.ts";

export class StoreOnFile implements WorkStore {
  private readonly file: SqliteStore;
  private letGo: (() => void) | undefined;
  private held: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = new SqliteStore(join(dataDir, DATABASE_FILE));
  }

  transaction: WorkStore["transaction"] = async (work) => {
    await this.held;
    return this.file.transaction(work);
  };

  holdTransactions(): void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held = promise;
    this.letGo = resolve;
  }

  letTransactionsGo(): void {
    this.letGo?.();
  }

  close(): void {
    this.file.close();
  }
}

export type BorosOfTest = {
  readonly app: TestApplication;
  readonly store: StoreOnFile;
  readonly troubles: RecordedTroubles;
};

export class ClosingBench {
  readonly dataDir = mkdtempSync(join(tmpdir(), "boros-serve-closing-"));
  readonly checks = new FakeChecks();

  async openBorosWithStreamAsked(): Promise<BorosOfTest> {
    const store = new StoreOnFile(this.dataDir);
    const troubles = new RecordedTroubles();
    const { checks } = this;
    const project = PROJECT_CHECKED_ONCE_WHOLE;
    const app = testApplication({ store, troubles, checks, project, clock: CLOCK });
    await plan(app, stream, oneStep);
    return { app, store, troubles };
  }

  openNextBoros({ app }: BorosOfTest): BorosOfTest {
    const store = new StoreOnFile(this.dataDir);
    const troubles = new RecordedTroubles();
    return { app: { ...app, store, troubles }, store, troubles };
  }

  isLockHeld(): boolean {
    return existsSync(join(this.dataDir, LOCK_FILE));
  }

  async closeSeeingLockHeldDuringPass({ store }: BorosOfTest, serving: Serving): Promise<void> {
    let hasClosed = false;
    store.holdTransactions();
    const closing = serving.close().then(() => {
      hasClosed = true;
    });
    await waitOnTheClockUntil(() => serving.passes().underWay !== undefined);
    expect([this.isLockHeld(), hasClosed]).toEqual([true, false]);
    store.letTransactionsGo();
    await closing;
    expect(serving.passes().underWay).toBeUndefined();
    expect(this.isLockHeld()).toBe(false);
    store.close();
  }

  remove(): void {
    rmSync(this.dataDir, { recursive: true, force: true });
  }
}
