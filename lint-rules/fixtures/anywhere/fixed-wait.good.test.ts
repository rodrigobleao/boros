import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it } from "vitest";

declare function isDone(): boolean;
declare const wakes: { wait(ms: number): Promise<boolean> };

it("pauses between two questions in a loop that asks", async () => {
  for (let tries = 0; tries < 400 && !isDone(); tries++) await sleep(25);
  while (!existsSync("held")) await sleep(10);
  do {
    await new Promise((resolve) => setTimeout(resolve, 5));
  } while (!isDone());
  expect(isDone()).toBe(true);
});

it("may wait on a port whose method is named wait, and may race a pause it does not wait for", async () => {
  expect(await wakes.wait(500)).toBe(false);
  expect(await Promise.race([wakes.wait(1), sleep(1_000, "still waiting")])).toBe(true);
});
