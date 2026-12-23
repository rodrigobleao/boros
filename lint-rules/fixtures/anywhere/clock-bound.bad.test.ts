import { expect, it } from "vitest";

declare function work(): Promise<void>;

it("bounds work by the clock of the machine", async () => {
  const started = Date.now();
  const before = performance.now();
  await work();
  expect(Date.now() - started).toBeLessThan(3_000); // expect: boros/no-clock-bound
  expect(performance.now() - before).toBeLessThanOrEqual(2_000); // expect: boros/no-clock-bound
  expect(Math.round(performance.now() - before)).toBeLessThan(2_000); // expect: boros/no-clock-bound
});

it("bounds it by a moment that must not have come yet", async () => {
  const until = Date.now() + 200;
  await work();
  expect(Date.now()).toBeLessThan(until); // expect: boros/no-clock-bound
});

it("bounds it with the limit written first", async () => {
  const started = Date.now();
  await work();
  expect(started + 200).toBeGreaterThan(Date.now()); // expect: boros/no-clock-bound
  expect(3_000).toBeGreaterThanOrEqual(performance.now() - started); // expect: boros/no-clock-bound
});

it("bounds it after giving a name to what the clock said", async () => {
  const started = Date.now();
  const before = performance.now();
  await work();
  const took = performance.now() - before;
  const seconds = Math.ceil((Date.now() - started) / 1_000);
  expect(took).toBeLessThan(2_000); // expect: boros/no-clock-bound
  expect(seconds).toBeLessThanOrEqual(2); // expect: boros/no-clock-bound
});
