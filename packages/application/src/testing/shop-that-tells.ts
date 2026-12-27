import { PolicySchema } from "@boros/kernel";
import { handClock } from "./clocks.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "./fakes.ts";
import { stopQueue } from "./stopped-queues.ts";
import { RecordedTroubles } from "./troubles.ts";

const THREE_PLACES = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 3 });
export const NOTICE = "the notice of the queue of the project shop";

export function shopThatTells(parts: Parameters<typeof testApplication>[0] = {}) {
  const clock = handClock();
  const troubles = new RecordedTroubles();
  const app = testApplication({ clock, troubles, policy: THREE_PLACES, ...parts });
  const lastToldOf = (subject: string) => troubles.ofQueues.findLast(({ about }) => about === subject)?.wrong;
  const stopUntold = (project = TEST_PROJECT, id = "stop-1", since = clock.now()) =>
    stopQueue(app, project, { id, since, ownerToldAt: undefined });
  return { app, clock, troubles, lastToldOf, stopUntold };
}
