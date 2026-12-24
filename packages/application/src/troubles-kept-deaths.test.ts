import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Application } from "./ports.ts";
import { type Quotas, quotasOf } from "./quota.ts";
import { handClock } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { TEST_POLICY } from "./testing/projects.ts";
import type { Troubles } from "./troubles.ts";
import { type Keeper, openTroubles, recordTelling } from "./troubles-kept.ts";

/** Three runtimes that are given work: one whose quota is read, one that never is, one only the second time. */
const POLICY = PolicySchema.parse({
  ...TEST_POLICY,
  routes: {
    implement: { runtime: "limited" },
    plan: { runtime: "broken" },
    review: { runtime: "waking" },
  },
});

/** Two passes over the quota of three runtimes, each read one call to the outside world. */
const CALLS_IN_TWO_PASSES = 6;

/** Troubles that record every telling into the store, one after another, in the order they were told. */
class KeptInStore implements Troubles {
  private readonly keeper: Keeper;
  private recording: Promise<void> = Promise.resolve();

  constructor(keeper: Keeper) {
    this.keeper = keeper;
  }

  tell(about: string, wrong: readonly string[]): void {
    this.recording = this.recording.then(() => recordTelling(this.keeper, about, wrong));
  }

  /** Answers when every telling so far is recorded. */
  recorded(): Promise<void> {
    return this.recording;
  }
}

/** Quotas shared by every process: `broken` always fails, `waking` fails only the first time it is read. */
function quotasOfTheWorld(): Quotas {
  let wakingReads = 0;
  return {
    read: async (runtime) => {
      if (runtime === "broken") throw new Error("Claude Code is not signed in.");
      if (runtime === "waking" && ++wakingReads === 1) throw new Error("The forge is away.");
      return [];
    },
  };
}

/** A process of boros over the store and the world, whose troubles are kept in that store. */
function processOver(store: MemoryStore, quotas: Quotas) {
  const clock = handClock();
  const keeper = { store, clock, policy: POLICY };
  const troubles = new KeptInStore(keeper);
  return { app: testApplication({ store, clock, policy: POLICY, quotas, troubles }), troubles, keeper };
}

async function twoPasses(app: Application): Promise<void> {
  await quotasOf(app);
  await quotasOf(app);
}

/** The open troubles that a process that lived through both passes leaves. */
async function lived() {
  const { app, troubles, keeper } = processOver(new MemoryStore(), quotasOfTheWorld());
  await twoPasses(app);
  await troubles.recorded();
  return openTroubles(keeper);
}

describe("the process dying while it tells troubles that are kept", () => {
  it("dies at every call that the passes make: none is left out", async () => {
    const { app } = processOver(new MemoryStore(), quotasOfTheWorld());
    expect(await callsIn(app, twoPasses)).toBe(CALLS_IN_TWO_PASSES);
  });

  it("leaves, when it lives, the trouble that lasts open and the one that was over closed", async () => {
    expect((await lived()).map(({ about, words }) => [about, words])).toEqual([
      ["the quota of broken", "The quota of broken could not be read. Claude Code is not signed in."],
    ]);
  });

  it.each(everyDeath(CALLS_IN_TWO_PASSES))(
    "at call $atCall, $moment it took effect: a new process ends with the same open troubles as one that lived",
    async (death) => {
      const store = new MemoryStore();
      const quotas = quotasOfTheWorld();
      const first = processOver(store, quotas);
      const dying = mortal(first.app, death);
      await Promise.race([twoPasses(dying.app), dying.died]);
      await dying.atRest();
      await first.troubles.recorded();

      const second = processOver(store, quotas);
      await twoPasses(second.app);
      await second.troubles.recorded();

      expect(await openTroubles(second.keeper)).toEqual(await lived());
    },
  );
});
