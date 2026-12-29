import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { StoredEvent } from "@boros/application";
import { TEST_PROJECT } from "@boros/application/testing";
import { CommandIdSchema, EventIdSchema, InstantSchema, SequenceSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHOP, type Watching, watching } from "../testing/watching.ts";

let watch: Watching;
beforeEach(async () => {
  watch = await watching();
});
afterEach(() => watch.end());

/** Two turns of a feed, each event large: far more than the line between boros and a client holds unread. */
const EVENTS = 400;
/** As large as an event that the log takes can be made here: a plan of five steps, each as long as a step may be. */
const LARGE = Array.from({ length: 5 }, () => ({ title: "A step", instructions: "x".repeat(20_000) }));

function largeEvents(): StoredEvent[] {
  const stream = StreamIdSchema.parse("long");
  return Array.from({ length: EVENTS }, (_, index) => ({
    meta: {
      id: EventIdSchema.parse(`long-${index + 1}`),
      organization: TEST_PROJECT.organization,
      project: TEST_PROJECT.id,
      actor: { kind: "system" } as const,
      stream,
      sequence: SequenceSchema.parse(index + 1),
      causedBy: CommandIdSchema.parse("command-1"),
      occurredAt: InstantSchema.parse(index + 1),
    },
    body: { type: "StreamPlanned", intent: "A long plan.", plan: LARGE },
  }));
}

describe("a client that reads slower than boros writes", () => {
  it("is waited for: nothing more is read from the store for it until it took what was sent, and then all comes in order", async () => {
    const { held, served } = watch;
    const { store } = served.app;
    await store.transaction((tx) => tx.append(largeEvents()));
    let readings = 0;
    const whole = store.transaction.bind(store);
    store.transaction = (work) => {
      readings += 1;
      return whole(work);
    };

    // A client that asks for the whole log and then reads nothing of the answer.
    const { port, hostname } = new URL(served.url);
    const socket = connect(Number(port), hostname);
    socket.pause();
    socket.write(
      `GET ${SHOP}/feed?after=0 HTTP/1.1\r\nHost: ${hostname}\r\nAuthorization: Bearer ${served.tokens.ana}\r\n\r\n`,
    );
    try {
      await held.reached(1);
      // The end of the log was read to open the line, and then the first two hundred events.
      expect(readings).toBe(2);
      await held.turn();
      await held.turn();
      expect(readings).toBe(2);

      // It starts to read, and every event reaches it once, in the order it was recorded.
      const ids: number[] = [];
      let unread = "";
      socket.on("data", (chunk) => {
        unread += chunk.toString("latin1");
        let end = 0;
        for (const found of unread.matchAll(/id: ([0-9]+)\ndata: /g)) {
          ids.push(Number(found[1]));
          end = found.index + found[0].length;
        }
        // What is kept is too short to hold a whole match again, and long enough for the start of one.
        unread = unread.slice(Math.max(end, unread.length - 32));
      });
      socket.resume();
      for (let poll = 0; poll < 2_000 && ids.length < EVENTS; poll++) {
        held.release();
        await sleep(5);
      }
      expect(ids).toEqual(Array.from({ length: EVENTS }, (_, index) => index + 1));
      expect(readings).toBeGreaterThan(2);
    } finally {
      socket.destroy();
    }
  });
});
