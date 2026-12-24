import { setTimeout as sleep } from "node:timers/promises";

const LOOK_AGAIN_MS = 10;

const LOOKS_BEFORE_GIVING_UP = 500;

export async function waitOnTheClockUntil(holds: () => boolean | Promise<boolean>): Promise<void> {
  for (let look = 0; look < LOOKS_BEFORE_GIVING_UP && !(await holds()); look++) await sleep(LOOK_AGAIN_MS);
  if (await holds()) return;
  throw new Error(
    `What the test waited for did not happen in ${LOOKS_BEFORE_GIVING_UP} looks ${LOOK_AGAIN_MS} ms apart: ${holds.toString()}`,
  );
}
