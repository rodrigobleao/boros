import { type Instant, InstantSchema } from "@boros/kernel";
import type { Application } from "../ports.ts";
import { runUntilIdle } from "../service/run.ts";
import type { HandClock } from "./clocks.ts";

/** The instant at which the next effect that failed is tried again, when one waits for it. */
async function nextTry(app: Application, now: Instant): Promise<Instant | undefined> {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  const retries = pending.flatMap(({ retryAt }) => (retryAt !== undefined && retryAt > now ? [retryAt] : []));
  return retries.length === 0 ? undefined : InstantSchema.parse(Math.min(...retries));
}

/**
 * Works until nothing is left to do, moving the clock to the next try of each effect that failed,
 * until none waits for one: what a boros that serves does over the pauses of the policy. It moves
 * the clock to no other instant, so a stream that stopped is not taken up again by it.
 */
export async function runPastPauses(app: Application, clock: HandClock): Promise<void> {
  for (;;) {
    await runUntilIdle(app);
    const at = await nextTry(app, clock.now());
    if (at === undefined) return;
    clock.advance(at - clock.now());
  }
}

export async function workOverPausesFor(app: Application, clock: HandClock, ms: number): Promise<void> {
  const end = clock.now() + ms;
  for (;;) {
    await runUntilIdle(app);
    const at = await nextTry(app, clock.now());
    if (at === undefined || at > end) break;
    clock.advance(at - clock.now());
  }
  clock.advance(end - clock.now());
}
