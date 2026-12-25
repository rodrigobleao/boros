import { MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Application, Clock, WorkStore } from "./ports.ts";
import { type Quotas, quotasOf } from "./quota.ts";
import { type HandClock, handClock } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { TEST_POLICY } from "./testing/projects.ts";
import { RecordedTroubles } from "./testing/troubles.ts";
import type { Troubles } from "./troubles.ts";
import { openTroubles, recordTelling } from "./troubles-kept.ts";

const START_MS = 1_000_000;

const POLICY = PolicySchema.parse({
  ...TEST_POLICY,
  routes: {
    implement: { runtime: "limited" },
    plan: { runtime: "broken" },
    review: { runtime: "waking" },
  },
});

const CALLS_IN_TWO_PASSES = 6;

class KeptInStore implements Troubles {
  store: WorkStore;
  private readonly clock: Clock;
  private recording: Promise<void> = Promise.resolve();

  constructor(store: WorkStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  tell(about: string, wrong: readonly string[]): void {
    this.recording = this.recording.then(() =>
      recordTelling({ store: this.store, clock: this.clock, policy: POLICY }, about, wrong),
    );
  }

  everyTellingKept(): Promise<void> {
    return this.recording;
  }
}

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

type World = { readonly store: MemoryStore; readonly quotas: Quotas; readonly clock: HandClock };

const newWorld = (): World => ({
  store: new MemoryStore(),
  quotas: quotasOfTheWorld(),
  clock: handClock(START_MS),
});

const openTroublesOfWorld = (world: World) =>
  openTroubles({ ...world, policy: POLICY, troubles: new RecordedTroubles() });

function processOverWorld({ store, quotas, clock }: World) {
  const troubles = new KeptInStore(store, clock);
  return { app: testApplication({ store, clock, policy: POLICY, quotas, troubles }), troubles };
}

async function passTwiceOverQuotas(
  app: Application,
  troubles: KeptInStore,
  clock: HandClock,
  died: Promise<void>,
) {
  for (let pass = 0; pass < 2; pass++) {
    await quotasOf(app);
    await Promise.race([troubles.everyTellingKept(), died]);
    clock.advance(MS_PER_MINUTE);
  }
}

const keptBeforeDying: boolean[] = [];

const BROKEN = "the quota of broken";
const BROKEN_WORDS = "The quota of broken could not be read. Claude Code is not signed in.";

describe("the process dying while it tells troubles that are kept", () => {
  it("dies at every call that the passes make: none is left out", async () => {
    const world = newWorld();
    const { app, troubles } = processOverWorld(world);
    const counted = await callsIn(app, (app) =>
      passTwiceOverQuotas(app, troubles, world.clock, new Promise(() => {})),
    );
    expect(counted).toBe(CALLS_IN_TWO_PASSES);
  });

  it("leaves, when it lives, the trouble that lasts open since it was first told, and the one that was over closed", async () => {
    const world = newWorld();
    const { app, troubles } = processOverWorld(world);
    await passTwiceOverQuotas(app, troubles, world.clock, new Promise(() => {}));
    expect(await openTroublesOfWorld(world)).toEqual([
      { about: BROKEN, words: BROKEN_WORDS, firstTold: START_MS, lastTold: START_MS + MS_PER_MINUTE },
    ]);
  });

  it.each(everyDeath(CALLS_IN_TWO_PASSES))(
    "at call $atCall, $moment it took effect: a new process keeps the trouble open since the first telling that was kept",
    async (death) => {
      const world = newWorld();
      const first = processOverWorld(world);
      const dying = mortal(first.app, death);
      first.troubles.store = dying.app.store;
      await Promise.race([
        passTwiceOverQuotas(dying.app, first.troubles, world.clock, dying.died),
        dying.died,
      ]);
      await dying.atRest();
      const left = await openTroublesOfWorld(world);
      const kept = left.some(({ about }) => about === BROKEN);
      keptBeforeDying.push(kept);
      world.clock.advance(MS_PER_MINUTE);
      const startedAgain = world.clock.now();

      const second = processOverWorld(world);
      await passTwiceOverQuotas(second.app, second.troubles, world.clock, new Promise(() => {}));

      expect(await openTroublesOfWorld(world)).toEqual([
        {
          about: BROKEN,
          words: BROKEN_WORDS,
          firstTold: kept ? START_MS : startedAgain,
          lastTold: startedAgain + MS_PER_MINUTE,
        },
      ]);
    },
  );

  it("was died at both before the trouble was kept and after: each way above was taken", () => {
    expect(new Set(keptBeforeDying)).toEqual(new Set([true, false]));
  });
});
