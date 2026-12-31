import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Awaitable, StoredEvent, WorkStore } from "../ports.ts";
import { stored } from "./stored.ts";

const asked = StreamIdSchema.parse("stream-a");
const beside = StreamIdSchema.parse("stream-b");

const eventsSaying = (...bodies: object[]): StoredEvent[] =>
  bodies.map((body, index) => stored(asked, index + 1, index + 1, body));

const OPENED = { type: "StreamOpened", intent: 'It says "type":"UrgencySaid" in its words.' };
const SAID = { type: "UrgencySaid" };
const TAKEN_BACK = { type: "UrgencyTakenBack" };

export function describeUrgencyInStore(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, asked whether it was ever said that a stream is urgent`, () => {
    it.each([
      { log: "that has no event", events: [], wasSaid: false },
      { log: "of which it was never said", events: eventsSaying(OPENED), wasSaid: false },
      { log: "of which it was said", events: eventsSaying(OPENED, SAID), wasSaid: true },
      { log: "of which it was taken back", events: eventsSaying(OPENED, SAID, TAKEN_BACK), wasSaid: true },
    ])("answers $wasSaid for a stream $log, and the same after a new start", async ({ events, wasSaid }) => {
      const before = await open();
      const ask = (store: WorkStore) => store.transaction((tx) => tx.wasUrgencyEverSaid(asked));
      await before.transaction((tx) => tx.append([stored(beside, 1, 1, OPENED), ...events]));
      expect(await ask(before)).toBe(wasSaid);
      const after = await again(before);
      expect(await ask(after)).toBe(wasSaid);
      expect(await after.transaction((tx) => tx.wasUrgencyEverSaid(beside))).toBe(false);
      await after.close();
    });
  });
}
