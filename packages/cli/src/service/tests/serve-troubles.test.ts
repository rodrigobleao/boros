import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mintToken } from "@boros/api";
import { listTroublesToShow, type OpenTrouble, subjectThatMayWorkAgain } from "@boros/application";
import { FakeInbox, handClock, MemoryStore, testApplication } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TroublesSaidOnce } from "../../shared/troubles.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type Serving, serve } from "../serve.ts";

const access = { tokens: [mintToken("ana").entry] };
const READING_EVERY_MS = 10;
const AWAY = "In the project shop: What is asked of the project could not be read. The place is away.";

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

describe("the troubles of a boros that serves", () => {
  it("are kept while they are open, without what the boros before it left, and gone once they are over", async () => {
    const store = new MemoryStore();
    const clock = handClock();
    const left = { words: "Left by the one before.", since: clock.now() };
    await store.transaction((tx) => tx.replaceOpenTroubles(subjectThatMayWorkAgain("the work"), [left]));
    const inbox = new FakeInbox();
    inbox.onWaiting = () => {
      throw new Error("The place is away.");
    };
    const app = testApplication({ store, clock, inbox, troubles: new TroublesSaidOnce(() => {}) });
    let shown: OpenTrouble[] = [];
    const waitUntilShown = async (count: number) => {
      await waitOnTheClockUntil(() => {
        void listTroublesToShow(app).then((open) => {
          shown = open;
        });
        return shown.length === count && shown.every(({ words }) => words !== left.words);
      });
    };

    serving = await serve(app, dataDir, access, "127.0.0.1:0", READING_EVERY_MS);
    await waitUntilShown(1);
    expect(shown.map(({ words }) => words)).toEqual([AWAY]);

    inbox.onWaiting = () => {};
    await waitUntilShown(0);
    expect(shown).toEqual([]);
  });
});
