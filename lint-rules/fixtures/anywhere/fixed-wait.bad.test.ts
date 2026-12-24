import { setTimeout as sleep } from "node:timers/promises";
import { it } from "vitest";

declare function start(): void;

it("waits an amount of time and hopes the work is done", async () => {
  start();
  await sleep(50); // expect: boros/no-fixed-wait
  await sleep(20, "late"); // expect: boros/no-fixed-wait
  await new Promise((resolve) => setTimeout(resolve, 25)); // expect: boros/no-fixed-wait
  await new Promise((done) => { // expect: boros/no-fixed-wait
    setTimeout(done, 5);
  });
});

it("waits an amount of time in a loop that asks nothing", async () => {
  for (const _ of [1, 2]) {
    await sleep(5); // expect: boros/no-fixed-wait
  }
});
