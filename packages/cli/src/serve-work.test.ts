import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { mintToken } from "@boros/api";
import type { WorkStore } from "@boros/application";
import {
  type FakeEnding,
  FakeInbox,
  MemoryStore,
  measured,
  openOwn,
  proposal,
  RecordedTroubles,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
  waitingRequest,
} from "@boros/application/testing";
import { InstantSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOCK } from "./compose.ts";
import { LOCK_FILE } from "./constants.ts";
import { type Serving, serve } from "./serve.ts";
import { TroublesSaidOnce } from "./troubles.ts";

/** How long a runtime of these tests is on hold, and how often a test looks whether something happened. */
const HOLD_MS = 300;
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
  vi.restoreAllMocks();
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function until(holds: () => boolean): Promise<void> {
  for (let poll = 0; poll < POLLS && !holds(); poll++) await sleep(POLL_MS);
  expect(holds()).toBe(true);
}

/** Asks the API that is served for work with one step, under the name given. */
function ask(stream: string): Promise<Response> {
  const steps = [{ title: "Add the model", instructions: "Create the book model." }];
  return fetch(`${serving?.url}/v1/projects/${TEST_PROJECT.id}/requests`, {
    method: "POST",
    headers: { authorization: `Bearer ${ana.token}`, "content-type": "application/json" },
    body: JSON.stringify({ intent: "Sell books in the shop.", stream, steps }),
  });
}

const merged = (app: TestApplication, stream: string) => app.world.log.includes(`merge ${stream}`);

/**
 * An application on the clock of the machine, whose first run finds its runtime on hold for a
 * moment. It says its troubles as boros does, on the error output.
 */
function onHold(store: WorkStore = new MemoryStore()): TestApplication {
  const app = testApplication({ store, clock: CLOCK, troubles: new TroublesSaidOnce() });
  app.world.onRun = () =>
    app.world.requests.length > 1
      ? done
      : { kind: "postponed", until: InstantSchema.parse(Date.now() + HOLD_MS), why: "Out of quota." };
  return app;
}

describe("a boros that serves", () => {
  it("works again by itself when a runtime on hold takes work again", async () => {
    const app = onHold();
    serving = await serve(app, dataDir, access, "127.0.0.1:0");
    expect((await ask("books")).status).toBe(202);

    await until(() => merged(app, "books"));
    expect(app.world.requests).toHaveLength(2);
  });

  it("does not work any more once it is closed, also when the time it waited for comes", async () => {
    const app = onHold();
    serving = await serve(app, dataDir, access, "127.0.0.1:0");
    await ask("books");
    await until(() => app.world.requests.length === 1);

    await serving.close();
    serving = undefined;
    await sleep(2 * HOLD_MS);
    expect(app.world.requests).toHaveLength(1);
    expect(existsSync(join(dataDir, LOCK_FILE))).toBe(false);
  });

  it("ends at once when it is closed, also while a call waits for its answer, and listens no more", async () => {
    const store = new MemoryStore();
    const state = { stuck: false };
    const sticking: WorkStore = {
      close: () => {},
      transaction: (work) => (state.stuck ? new Promise(() => {}) : store.transaction(work)),
    };
    const open = await serve(testApplication({ store: sticking }), dataDir, access, "127.0.0.1:0");
    serving = open;
    state.stuck = true;
    const unanswered = ask("books").then(
      () => "answered",
      () => "cut",
    );
    await sleep(10 * POLL_MS);

    await open.close();
    serving = undefined;
    expect(await unanswered).toBe("cut");
    await expect(fetch(`${open.url}/healthz`)).rejects.toThrow();
  });

  it("works on what a reading of its inbox took in, and reads no more once it is closed", async () => {
    const inbox = new FakeInbox();
    const app = testApplication({ inbox, clock: CLOCK });
    const open = await serve(app, dataDir, access, "127.0.0.1:0", POLL_MS);
    serving = open;
    await sleep(POLL_MS);
    inbox.ask(TEST_PROJECT, waitingRequest(1, "Sell maps"));
    await until(() => merged(app, "asked-1"));

    await open.close();
    serving = undefined;
    const read = inbox.readings;
    await sleep(10 * POLL_MS);
    expect(inbox.readings).toBe(read);
  });

  it("is closed only once the reading under way has ended, after it listens no more", async () => {
    const inbox = new FakeInbox();
    inbox.ask(TEST_PROJECT, waitingRequest(1, "Sell maps"));
    const held = Promise.withResolvers<void>();
    inbox.onAcknowledge = () => held.promise;
    const open = await serve(testApplication({ inbox, clock: CLOCK }), dataDir, access, "127.0.0.1:0");
    serving = open;
    await until(() => inbox.acknowledgements.length === 1);

    let closed = false;
    const closing = open.close().then(() => {
      closed = true;
      return [...inbox.written];
    });
    serving = undefined;
    const listening = () =>
      fetch(`${open.url}/healthz`).then(
        () => true,
        () => false,
      );
    for (let poll = 0; poll < POLLS && (await listening()); poll++) await sleep(POLL_MS);
    expect(await listening()).toBe(false);
    expect(closed).toBe(false);
    held.resolve();
    expect(await closing).toEqual(["asked-1"]);
  });

  it("works on what a later look asked of a project by itself, and looks no more once it is closed", async () => {
    const parked = "parked: broken, attempts_exhausted, 1 time. The last time: The gate tests failed.";
    const { app, asked } = await measured({ perDay: 6, open: 1 }, [proposal("one", [parked])]);
    // A stream of its own has work ahead, so the first look asks nothing: the request comes when it is in the trunk.
    await openOwn(app, StreamIdSchema.parse("improve-zero"), ["a fact"]);
    const troubles = new RecordedTroubles();
    const open = await serve({ ...app, troubles }, dataDir, access, "127.0.0.1:0", POLL_MS, POLL_MS);
    serving = open;
    await until(() => merged(app, "improve-one"));
    expect(app.world.log.indexOf("merge improve-zero")).toBeLessThan(
      app.world.log.indexOf("plan improve-one"),
    );
    expect(asked()).not.toEqual([]);

    await open.close();
    serving = undefined;
    const told = troubles.told.length;
    await sleep(10 * POLL_MS);
    expect(troubles.told).toHaveLength(told);
  });

  it("carries out what its API is asked while the run of another stream goes on", async () => {
    const app = testApplication({ clock: CLOCK });
    const run = Promise.withResolvers<FakeEnding>();
    app.world.onRun = (request) => (request.workspace.stream === "slow" ? run.promise : done);
    serving = await serve(app, dataDir, access, "127.0.0.1:0");
    await ask("slow");
    await until(() => app.world.log.includes("run slow step 0 attempt 1"));

    await ask("quick");
    await until(() => merged(app, "quick"));
    expect(merged(app, "slow")).toBe(false);
    run.resolve(done);
    await until(() => merged(app, "slow"));
  });

  it("says on its error output that its work failed, and goes on when it is asked again", async () => {
    const store = new MemoryStore();
    const state = { broken: false };
    const breaking: WorkStore = {
      close: () => {},
      transaction: (work) =>
        state.broken ? Promise.reject(new Error("The store is gone.")) : store.transaction(work),
    };
    const said: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((line) => said.push(String(line)) > 0);
    const app = onHold(breaking);
    serving = await serve(app, dataDir, access, "127.0.0.1:0");
    await ask("books");
    await until(() => app.world.requests.length === 1);

    state.broken = true;
    await until(() => said.includes("boros: The store is gone.\n"));
    state.broken = false;
    await ask("maps");
    await until(() => merged(app, "books") && merged(app, "maps"));
  });

  it("says on its error output each request that it failed to serve, and answers that it failed", async () => {
    const said: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((line) => said.push(String(line)) > 0);
    // Only a request asks for an id here: the work, which has nothing to do, fails at nothing.
    const ids = {
      next: (): string => {
        throw new Error("There are no ids left.");
      },
    };
    // The troubles are said as boros says them, and written down as they were told.
    const written = new RecordedTroubles();
    const spoken = new TroublesSaidOnce();
    const troubles = {
      tell: (about: string, wrong: readonly string[]) => {
        written.tell(about, wrong);
        spoken.tell(about, wrong);
      },
    };
    serving = await serve(testApplication({ ids, troubles }), dataDir, access, "127.0.0.1:0");

    expect((await ask("books")).status).toBe(500);
    expect(said).toEqual(["boros: There are no ids left.\n"]);
    expect((await ask("books")).status).toBe(500);
    expect(said).toEqual(["boros: There are no ids left.\n", "boros: There are no ids left.\n"]);
    // Each request that failed is a trouble of the API that is over as soon as it is answered.
    const failed = { about: "the API", wrong: ["There are no ids left."] };
    expect(written.told.filter(({ about }) => about === "the API")).toEqual([
      failed,
      { about: "the API", wrong: [] },
      failed,
      { about: "the API", wrong: [] },
    ]);
  });
});

describe("a failure of the API of a boros that serves", () => {
  it("is said on its error output, and boros goes on serving and working", async () => {
    const store = new MemoryStore();
    const state = { broken: false };
    const breaking: WorkStore = {
      close: () => {},
      transaction: (work) =>
        state.broken ? Promise.reject(new Error("The store is gone.")) : store.transaction(work),
    };
    const said: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((line) => said.push(String(line)) > 0);
    // The troubles are said as boros says them: on its error output.
    const app = testApplication({ store: breaking, clock: CLOCK, troubles: new TroublesSaidOnce() });
    serving = await serve(app, dataDir, access, "127.0.0.1:0");
    // Nothing was asked yet, so boros waits and its work reads no store: only the API can fail here.
    await sleep(10 * POLL_MS);

    state.broken = true;
    expect((await ask("books")).status).toBe(500);
    expect(said).toEqual(["boros: The store is gone.\n"]);
    state.broken = false;
    expect((await ask("books")).status).toBe(202);
    await until(() => merged(app, "books"));
  });
});

describe("a boros that cannot start to serve", () => {
  let taken: Server;
  beforeEach(async () => {
    taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
  });
  afterEach(() => new Promise((resolve) => taken.close(resolve)));

  it("says why, and leaves the data folder to the next boros", async () => {
    const address = taken.address();
    const port = address !== null && typeof address !== "string" ? address.port : 0;
    const app = testApplication({});

    await expect(serve(app, dataDir, access, `127.0.0.1:${port}`)).rejects.toThrow("EADDRINUSE");
    expect(existsSync(join(dataDir, LOCK_FILE))).toBe(false);
  });
});
