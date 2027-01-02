import { CommandIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { testApplication } from "./fakes.ts";
import { MemoryStore } from "./memory-store.ts";
import { oneStep, plan } from "./requests.ts";
import { describeWorkStore } from "./store-contract.ts";

// A store in memory has no process that starts again: it is the same store for as long as it is held.
describeWorkStore(
  "the store in memory",
  () => new MemoryStore(),
  (store) => store,
  (store) => store,
);

describe("the store in memory, losing its last commit", () => {
  it("goes back to before the last command it recorded, past the transactions that only read", async () => {
    const store = new MemoryStore();
    const app = testApplication({ store });
    const first = StreamIdSchema.parse("first");
    const second = StreamIdSchema.parse("second");
    await plan(app, first, oneStep);
    await plan(app, second, oneStep);
    await store.transaction((tx) => tx.pendingEffects());

    store.loseLastCommit();

    expect(store.eventsOf(first)).not.toEqual([]);
    expect(store.eventsOf(second)).toEqual([]);
    const kept = await store.transaction((tx) => tx.hasCommand(CommandIdSchema.parse("plan-first")));
    const lost = await store.transaction((tx) => tx.hasCommand(CommandIdSchema.parse("plan-second")));
    expect([kept, lost]).toEqual([true, false]);
  });
});
