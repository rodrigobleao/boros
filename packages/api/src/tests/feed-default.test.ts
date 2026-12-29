import { setTimeout as sleep } from "node:timers/promises";
import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { timedPause } from "../feed.ts";
import { whenNthReadingSettles } from "../testing/readings.ts";
import { type Served, serve } from "../testing/served.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;
const READING_OF_THE_FIRST_TURN = 2;

describe("a feed on the clock of the machine", () => {
  it("finds by itself, within its wait, what was recorded after it opened", async () => {
    const firstTurnFoundNothing = whenNthReadingSettles(served.app.store, READING_OF_THE_FIRST_TURN);
    const line = await served.follow("ana", `${shop}/feed`);
    expect(await line.next()).toEqual({ kind: "comment" });
    await firstTurnFoundNothing;

    await served.call("ana", "POST", `${shop}/requests`, { intent: "Sell books.", stream: "books" });
    expect(await line.next()).toMatchObject({ kind: "message", data: { meta: { stream: "books" } } });
    expect(served.failures).toEqual([]);
    line.leave();
  });

  it("waits as long as it is told", async () => {
    const started = performance.now();
    await timedPause(60, new AbortController().signal);
    expect(performance.now() - started).toBeGreaterThanOrEqual(50);
  });

  it("stops waiting at once when its feed ends, and never starts for a feed that ended", async () => {
    const ending = new AbortController();
    const waiting = timedPause(5_000, ending.signal).then(
      () => "waited",
      () => "over",
    );
    ending.abort();
    expect(await Promise.race([waiting, sleep(1_000, "still waiting")])).toBe("over");
    await expect(timedPause(5_000, ending.signal)).rejects.toThrow();
  });
});
