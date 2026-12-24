import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { mintToken } from "@boros/api";
import type { WorkStore } from "@boros/application";
import {
  type FakeEnding,
  MemoryStore,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RequestSchema, submit } from "./commands.ts";
import { CLOCK } from "./compose.ts";
import { type Serving, serve } from "./serve.ts";
import { afterAPaceOf } from "./testing/witness.ts";

/** How often the watch of these tests reads the store, and how often a test looks whether something happened. */
const POLL_MS = 10;
const POLLS = 500;

const ana = mintToken("ana");
const access = { tokens: [ana.entry] };
const done: FakeEnding = { kind: "succeeded", summary: "done" };

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-serve-"));
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function until(holds: () => boolean): Promise<void> {
  for (let poll = 0; poll < POLLS && !holds(); poll++) await sleep(POLL_MS);
  expect(holds()).toBe(true);
}

const merged = (app: TestApplication, stream: string) => app.world.log.includes(`merge ${stream}`);

/**
 * Asks for work as the command line does: another application over the same store, as another
 * process would be, which neither calls the API nor tells the boros that serves.
 */
function fromTheCommandLine(app: TestApplication, stream: string): Promise<unknown> {
  const other = testApplication({ store: app.store, ids: app.ids, clock: CLOCK });
  return submit(other, TEST_PROJECT, RequestSchema.parse({ intent: "Sell books.", stream }));
}

describe("a boros that serves", () => {
  it("carries out what the command line wrote to its store while the run of another stream goes on", async () => {
    const app = testApplication({ clock: CLOCK });
    const run = Promise.withResolvers<FakeEnding>();
    app.world.onRun = (request) => (request.workspace.stream === "slow" ? run.promise : done);
    await fromTheCommandLine(app, "slow");
    serving = await serve(app, dataDir, access, "127.0.0.1:0", undefined, undefined, POLL_MS);
    await until(() => app.world.log.includes("run slow step 0 attempt 1"));

    await fromTheCommandLine(app, "quick");
    await until(() => merged(app, "quick"));
    expect(merged(app, "slow")).toBe(false);
    run.resolve(done);
    await until(() => merged(app, "slow"));
  });

  it("reads its store no more once it is closed", async () => {
    const store = new MemoryStore();
    const state = { transactions: 0 };
    const counting: WorkStore = {
      close: () => {},
      transaction: (work) => {
        state.transactions += 1;
        return store.transaction(work);
      },
    };
    const app = testApplication({ store: counting, clock: CLOCK });
    const open = await serve(app, dataDir, access, "127.0.0.1:0", undefined, undefined, POLL_MS);
    serving = open;
    const started = state.transactions;
    await until(() => state.transactions > started + 1);

    await open.close();
    serving = undefined;
    const read = state.transactions;
    await afterAPaceOf(POLL_MS, until);
    expect(state.transactions).toBe(read);
  });
});
