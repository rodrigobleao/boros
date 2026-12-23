import { setTimeout as sleep } from "node:timers/promises";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BLOG as blog,
  COMMENT,
  messages,
  SHOP as shop,
  type Watching,
  watching,
} from "./testing/watching.ts";

const DAY_MS = 86_400_000;

let held: Watching["held"];
let served: Watching["served"];
let lines: Watching["lines"];
let follow: Watching["follow"];
let ask: Watching["ask"];
let end: Watching["end"];
beforeEach(async () => {
  ({ held, served, lines, follow, ask, end } = await watching());
});
afterEach(() => end());

describe("who may follow", () => {
  it("is whoever sends a token in the header, and never one that is written in the address", async () => {
    const without = await served.call(undefined, "GET", `${shop}/feed`);
    expect(without.status).toBe(401);
    for (const name of ["token", "access_token", "authorization"]) {
      const inAddress = await served.call(undefined, "GET", `${shop}/feed?${name}=${served.tokens.ana}`);
      expect(inAddress.status).toBe(401);
      const beside = await served.call("ana", "GET", `${shop}/feed?${name}=${served.tokens.ana}`);
      expect(beside.status).toBe(400);
    }
  });

  it("is told that there is no such project, or that its cursor cannot be read", async () => {
    const nowhere = await served.call("ana", "GET", "/v1/projects/no-such-project/feed");
    expect(nowhere.status).toBe(404);
    expect(await nowhere.json()).toMatchObject({ detail: "There is no project here." });
    for (const cursor of ["abc", "-1", "1.5", "", "1e3", "1234567890123456"]) {
      const inAddress = await served.call("ana", "GET", `${shop}/feed?after=${cursor}`);
      expect([cursor, inAddress.status]).toEqual([cursor, 400]);
      expect(await inAddress.json()).toMatchObject({ type: "urn:boros:problem:unreadable-request" });
    }
    const inHeader = await served.call("ana", "GET", `${shop}/feed`, undefined, { "last-event-id": "x" });
    expect(inHeader.status).toBe(400);
    const longest = await follow(`${shop}/feed?after=123456789012345`);
    expect(longest.response.status).toBe(200);
  });

  it("follows for as long as its token works: the line ends when the token stops working", async () => {
    const token = served.mintExpiring("ana", InstantSchema.parse(served.clock.now() + DAY_MS));
    const line = await served.follow({ token }, `${shop}/feed`);
    lines.push(line);
    expect(await line.next()).toEqual(COMMENT);
    await held.reached(1);
    served.clock.advance(DAY_MS - 1);
    await ask("first");
    await held.turn();
    expect((await messages(line, 1))[0]?.stream).toBe("first");

    served.clock.advance(1);
    await ask("second");
    held.release();
    expect(await line.next()).toBeUndefined();
  });
});

describe("how many may follow", () => {
  it("is sixteen at once over all the projects: the next is refused, and one that goes away frees its place", async () => {
    for (let client = 1; client <= 16; client++) {
      const line = await follow(`${client % 2 === 0 ? shop : blog}/feed`);
      expect([client, line.response.status]).toEqual([client, 200]);
    }
    const refused = await served.call("ana", "GET", `${shop}/feed`);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
    expect(await refused.json()).toEqual({
      type: "urn:boros:problem:too-many-followers",
      title: "Too many clients follow the work",
      status: 503,
      detail:
        "As many clients as boros serves at once follow the work already. Close one, or come back later.",
    });
    // A client that is refused takes no place, and every other route still answers.
    expect((await served.call("ana", "GET", `${shop}/streams`)).status).toBe(200);

    lines[0]?.leave();
    let taken = await served.call("ana", "GET", `${shop}/feed`);
    for (let poll = 0; poll < 400 && taken.status !== 200; poll++) {
      await sleep(5);
      taken = await served.call("ana", "GET", `${shop}/feed`);
    }
    expect(taken.status).toBe(200);
    // Only the place of the one that went is free.
    expect((await served.call("ana", "GET", `${shop}/feed`)).status).toBe(503);
    await taken.body?.cancel();
  });
});

describe("a feed that ends", () => {
  it("ends when the server closes, which does not wait for the client to go", async () => {
    const line = await follow(`${shop}/feed`);
    expect(await line.next()).toEqual(COMMENT);
    await held.reached(1);

    const closed = await Promise.race([served.close().then(() => "closed"), sleep(2_000, "still open")]);
    expect(closed).toBe("closed");
    expect(await line.next()).toBeUndefined();
  });

  it("ends, and tells boros why, when the store cannot be read", async () => {
    const line = await follow(`${shop}/feed`);
    expect(await line.next()).toEqual(COMMENT);
    await held.reached(1);
    const failure = new Error("the disk at /var/lib/boros is full");
    served.app.store.transaction = () => Promise.reject(failure);
    held.release();

    expect(await line.next()).toBeUndefined();
    expect(served.failures).toEqual([failure]);
  });

  /**
   * A line that the server ends while the store is being read for it: the reading has an event to
   * give, and is let go by whoever calls. Answers how to let it go, and how many waits were asked.
   */
  async function endedWhileRead(): Promise<{ reading: PromiseWithResolvers<void>; waits: number }> {
    const line = await follow(`${shop}/feed`);
    expect(await line.next()).toEqual(COMMENT);
    await held.reached(1);
    await ask("first");
    const { store } = served.app;
    const whole = store.transaction.bind(store);
    const reading = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    store.transaction = async (work) => {
      started.resolve();
      await reading.promise;
      return whole(work);
    };
    held.release();
    await started.promise;
    await served.close();
    expect(await line.next()).toBeUndefined();
    return { reading, waits: held.asked.length };
  }

  it("writes nothing and waits for nothing more once it ended, whatever the store then answers", async () => {
    const { reading, waits } = await endedWhileRead();
    reading.resolve();
    await sleep(20);
    expect(held.asked).toHaveLength(waits);
    expect(served.failures).toEqual([]);
  });

  it("says nothing of a reading that failed after it ended: nobody waited for it any more", async () => {
    const { reading, waits } = await endedWhileRead();
    reading.reject(new Error("the store was closed"));
    await sleep(20);
    expect(held.asked).toHaveLength(waits);
    expect(served.failures).toEqual([]);
  });
});
