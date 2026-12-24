import { setTimeout as sleep } from "node:timers/promises";
import { onTestFailed, onTestFinished } from "vitest";

const LOOK_AGAIN_MS = 10;

export async function waitOnTheClockUntil(holds: () => boolean | Promise<boolean>): Promise<void> {
  const waitedFor = `The test was still waiting for this to hold: ${holds.toString()}`;
  let held = false;
  let ended = false;
  onTestFinished(() => {
    ended = true;
  });
  onTestFailed(() => {
    if (!held) throw new Error(waitedFor);
  });
  while (!ended && !(await holds())) await sleep(LOOK_AGAIN_MS);
  if (ended) throw new Error(waitedFor);
  held = true;
}
