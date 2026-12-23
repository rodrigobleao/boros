import { expect, it } from "vitest";

declare function work(): Promise<{ took: number; order: string[] }>;

it("may say that work took at least some time, which a loaded machine only makes more true", async () => {
  const started = Date.now();
  const before = performance.now();
  await work();
  const waited = performance.now() - before;
  expect(Date.now() - started).toBeGreaterThanOrEqual(50);
  expect(waited).toBeGreaterThan(30);
  expect(50).toBeLessThanOrEqual(Date.now() - started);
});

it("may say that a moment it was given is not after the moment it reads", async () => {
  const started = Date.now();
  await work();
  expect(started).toBeLessThanOrEqual(Date.now());
});

it("may compare what is no reading of the clock: an order of events, a count, a length", async () => {
  const before = performance.now();
  const { took, order } = await work();
  const whole = performance.now() - before;
  expect(order.indexOf("started")).toBeLessThan(order.indexOf("ended"));
  expect(order.length).toBeLessThanOrEqual(2);
  // What the work measured of itself is no more than what the test measured around it.
  expect(took).toBeLessThanOrEqual(whole);
});

it("may give a name that another test gave to a reading of the clock", () => {
  const took = [1, 2].length;
  expect(took).toBeLessThan(3);
});
