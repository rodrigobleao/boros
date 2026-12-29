import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { statusOf, stream } from "../../testing/requests.ts";
import { abortGatesOf, parkByCause, stopQueueByCause } from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const SUBJECT = "the rehearsal of the project shop";

class StoreLockedOnceStopEnds extends MemoryStore {
  isLocked = false;

  override transaction: MemoryStore["transaction"] = async (work) => {
    if (this.isLocked) throw new Error("The database is locked.");
    return super.transaction((tx) =>
      work({
        ...tx,
        replaceQueueStop: (stop) => {
          this.isLocked = stop.ended !== undefined;
          return tx.replaceQueueStop(stop);
        },
      }),
    );
  };
}

describe("the rehearsal of a stopped queue whose end was recorded", () => {
  it("records nothing more, so a store that is locked right after it is no trouble to tell", async () => {
    const store = new StoreLockedOnceStopEnds();
    const clock = handClock();
    const troubles = new RecordedTroubles();
    const tell = troubles.tell.bind(troubles);
    const wasLockedWhenTold: boolean[] = [];
    troubles.tell = (subject, wrong) => {
      if (subject.about === SUBJECT) {
        wasLockedWhenTold.push(store.isLocked);
        store.isLocked = false;
      }
      tell(subject, wrong);
    };
    const app = testApplication({ store, clock, troubles });
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    abortGatesOf(app, () => false);

    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(wasLockedWhenTold).toEqual([true]);
    expect(troubles.told).toEqual([{ about: SUBJECT, wrong: [] }]);
    expect(troubles.kindOfEachSubject.get(SUBJECT)).toBe("lasting");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
