import { setTimeout as sleep } from "node:timers/promises";

export async function givesUpAfterSomePauses(holds: () => boolean): Promise<boolean> {
  for (let tries = 0; tries < 200 && !holds(); tries++) await sleep(50); // expect: boros/no-clock-bound
  return holds();
}

export async function givesUpWithTheLimitFirst(holds: () => boolean): Promise<void> {
  for (let look = 0; 500 >= look; look++) { // expect: boros/no-clock-bound
    if (holds()) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error("What the test waited for did not happen.");
}

export async function givesUpAtAMoment(holds: () => boolean): Promise<void> {
  const until = Date.now() + 1_000;
  while (!holds() && Date.now() < until) await sleep(10); // expect: boros/no-clock-bound
}

export async function givesUpAfterAsking(holds: () => boolean): Promise<void> {
  const until = performance.now() + 1_000;
  do { // expect: boros/no-clock-bound
    await sleep(10, undefined);
  } while (!holds() && performance.now() < until);
}
