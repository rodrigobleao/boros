import { setImmediate as nextTurnOfTheEventLoop } from "node:timers/promises";
import type { WorkStore } from "@boros/application";

export function whenNthReadingSettles(store: WorkStore, nth: number): Promise<unknown> {
  const transaction = store.transaction.bind(store);
  const settled = Promise.withResolvers<unknown>();
  let readings = 0;
  store.transaction = (work) => {
    const reading = transaction(work);
    readings += 1;
    if (readings === nth) settled.resolve(Promise.allSettled([reading]));
    return reading;
  };
  return settled.promise;
}

export type HeldReading = {
  readonly asked: Promise<void>;
  answerAndLetFeedReact(): Promise<void>;
  failAndLetFeedReact(failure: Error): Promise<void>;
};

export function holdNextReading(store: WorkStore): HeldReading {
  const transaction = store.transaction.bind(store);
  const asked = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<unknown>();
  store.transaction = (work) => {
    store.transaction = transaction;
    const reading = held.promise.then(() => transaction(work));
    settled.resolve(Promise.allSettled([reading]));
    asked.resolve();
    return reading;
  };
  const letFeedReact = async () => {
    await settled.promise;
    await nextTurnOfTheEventLoop();
  };
  return {
    asked: asked.promise,
    answerAndLetFeedReact: () => {
      held.resolve();
      return letFeedReact();
    },
    failAndLetFeedReact: (failure) => {
      held.reject(failure);
      return letFeedReact();
    },
  };
}
