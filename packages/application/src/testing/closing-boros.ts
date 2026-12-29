import { Closing, giveUpLongWaitsOnClosing } from "../agent/closing.ts";
import { type Shift, workUntilTold } from "../service/front.ts";
import { handNews } from "./beside-lasting-run.ts";
import type { TestApplication } from "./fakes.ts";
import { letWorkSettle, stream } from "./requests.ts";
import type { RecordedTroubles } from "./troubles.ts";

export const waitForEver = () => new Promise<never>(() => {});

export function startBorosThatCloses(app: TestApplication, more: Partial<Shift> = {}) {
  const closing = new Closing();
  const news = handNews();
  const told = Promise.withResolvers<boolean>();
  const seen: string[] = [];
  let hasEnded = false;
  const working = workUntilTold(giveUpLongWaitsOnClosing(app, closing), {
    before: () => {},
    wait: () => told.promise,
    asked: news.asked,
    passes: {
      began: () => seen.push("began"),
      ended: () => seen.push("ended"),
      idle: () => seen.push("idle"),
    },
    afterFailure: "goesOn",
    ...more,
  }).then(() => {
    hasEnded = true;
  });
  const beginToClose = () => {
    closing.beginClosing();
    told.resolve(false);
    news.raise();
    return working;
  };
  return { seen, working, hasEnded: () => hasEnded, beginToClose };
}

export async function readStoredWork({ store }: TestApplication) {
  await letWorkSettle();
  return store.transaction(async (tx) => ({
    events: await tx.eventsOf(stream),
    pending: await tx.pendingEffects(),
  }));
}

export function listTroubles({ told, ofRuntimes, ofQueues, ofProcessesLeft }: RecordedTroubles) {
  return [...told, ...ofRuntimes, ...ofQueues, ...ofProcessesLeft].filter(({ wrong }) => wrong.length > 0);
}
