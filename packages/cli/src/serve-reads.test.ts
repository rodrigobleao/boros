import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { mintToken } from "@boros/api";
import { recordTelling, ServiceSchema } from "@boros/application";
import { handClock, TEST_PROJECT, testApplication } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestSchema, submit } from "./commands.ts";
import { VERSION } from "./constants.ts";
import { type Serving, serve } from "./serve.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
// The commit is asked of git as boros starts to serve: here it is a known one, whatever folder the test runs in.
vi.mock("./commit.ts", () => ({ commitOf: () => COMMIT }));

const ana = mintToken("ana");
const access = { tokens: [ana.entry] };
const authorized = { authorization: `Bearer ${ana.token}` };
const START_MS = 7_000;
const POLL_MS = 10;
const POLLS = 500;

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

describe("a boros that serves", () => {
  it("says the version and the commit of its code, and since when it serves", async () => {
    const clock = handClock(START_MS);
    serving = await serve(testApplication({ clock }), dataDir, access, "127.0.0.1:0");
    clock.advance(500);

    const answered = await fetch(`${serving.url}/v1/service`, { headers: authorized });
    expect(ServiceSchema.parse(await answered.json())).toMatchObject({
      version: VERSION,
      commit: COMMIT,
      servingSince: START_MS,
      at: START_MS + 500,
      troubles: [],
    });
  });

  it("says how long ago the last pass of its work ended", async () => {
    const clock = handClock(START_MS);
    serving = await serve(testApplication({ clock }), dataDir, access, "127.0.0.1:0");
    const open = serving;
    // The first pass ends with nothing to do, however slow the machine is; then the clock moves on.
    for (let poll = 0; poll < POLLS && open.passes().lastIdleAt === undefined; poll++) await sleep(POLL_MS);
    expect(open.passes().lastEndedAt).toBe(START_MS);
    clock.advance(90_000);

    const answered = await fetch(`${open.url}/v1/service`, { headers: authorized });
    expect(ServiceSchema.parse(await answered.json())).toMatchObject({
      at: START_MS + 90_000,
      lastPassEndedMsAgo: 90_000,
    });
    // Read at each request, not as serving began.
    clock.advance(30_000);
    const later = await fetch(`${open.url}/v1/service`, { headers: authorized });
    expect(ServiceSchema.parse(await later.json()).lastPassEndedMsAgo).toBe(120_000);
  });

  it("says the troubles that are open where it works, as they were told", async () => {
    const clock = handClock(START_MS);
    const app = testApplication({ clock });
    serving = await serve(app, dataDir, access, "127.0.0.1:0");
    await recordTelling(app, "the quota of claude", ["Claude Code is not signed in."]);
    clock.advance(500);

    const answered = await fetch(`${serving.url}/v1/service`, { headers: authorized });
    expect(ServiceSchema.parse(await answered.json()).troubles).toEqual([
      {
        about: "the quota of claude",
        words: "Claude Code is not signed in.",
        firstTold: START_MS,
        lastTold: START_MS,
      },
    ]);
  });

  it("carries on its feed what a command of a terminal recorded, and ends at once with a feed open", async () => {
    const app = testApplication({});
    serving = await serve(app, dataDir, access, "127.0.0.1:0");
    const feed = await fetch(`${serving.url}/v1/projects/${TEST_PROJECT.id}/feed`, { headers: authorized });
    expect(feed.status).toBe(200);
    const reader = feed.body?.getReader();
    const decoder = new TextDecoder();
    const read = async () => decoder.decode((await reader?.read())?.value);
    expect(await read()).toBe(":\n\n");

    // The request does not come through the API: the feed finds it in the store, by asking again.
    await submit(app, TEST_PROJECT, RequestSchema.parse({ intent: "Sell maps.", stream: "maps" }));
    const message = await read();
    expect(message).toMatch(/^id: [0-9]+\ndata: \{.*"stream":"maps".*"type":"StreamOpened".*\}\n\n$/);

    const closed = await Promise.race([serving.close().then(() => "closed"), sleep(2_000, "still open")]);
    serving = undefined;
    expect(closed).toBe("closed");
    // The line is cut, or ended: either way the client is not left waiting.
    const after = await reader?.read().then(
      (chunk) => chunk.done,
      () => true,
    );
    expect(after).toBe(true);
  });
});
