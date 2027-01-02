import { type Application, lookAtLogAndOrders, type Shift } from "@boros/application";
import { WATCHING_EVERY_MS, watchTheLog } from "./log-watch.ts";
import type { Wakes } from "./wakes.ts";

export type WaitOfRun = Pick<Shift, "asked" | "wait"> & { readonly stop: () => Promise<void> };

export const NO_WAIT: WaitOfRun = { wait: () => false, stop: async () => {} };

export async function startWaitOfRun(
  app: Pick<Application, "store" | "projects" | "troubles">,
  wakes: Pick<Wakes, "asked" | "wait" | "wake">,
  watchingEveryMs: number = WATCHING_EVERY_MS,
): Promise<WaitOfRun> {
  let { markOfOrders: seen } = await lookAtLogAndOrders(app);
  const watch = watchTheLog(app, watchingEveryMs, () => wakes.wake());
  return {
    asked: () => wakes.asked(),
    wait: async (ms) => {
      const before = seen;
      const { markOfOrders, isAnyOrderStanding } = await lookAtLogAndOrders(app);
      seen = markOfOrders;
      // why: an order may be lifted after the last pass read it, and a run that saw none standing would end with work left; held by "works again, and does not end, when the order was lifted between the last pass and the wait"
      if (seen !== before) return true;
      return (ms !== undefined || isAnyOrderStanding) && wakes.wait(ms);
    },
    stop: () => watch.stop(),
  };
}
