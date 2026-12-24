import { setTimeout as sleep } from "node:timers/promises";

export async function waitsWithNoBound(holds: () => boolean): Promise<void> {
  while (!holds()) await sleep(10);
}

export async function asksUntilItIsThere(read: () => number | undefined): Promise<number> {
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    await sleep(10);
  }
}

export async function givesUpAfterEventLoopTurns(holds: () => boolean): Promise<boolean> {
  for (let turn = 0; turn < 10_000 && !holds(); turn++) await Promise.resolve();
  return holds();
}

export async function pausesOnceForEachStep(steps: readonly number[]): Promise<void> {
  for (const pause of steps) await sleep(pause);
}
