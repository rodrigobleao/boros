import { describe, expect, it } from "vitest";
import { until } from "./requests.ts";

describe("a wait for what a test needs", () => {
  it("ends when that holds, after as many turns as it took, and asks no more", async () => {
    let asked = 0;
    await until(() => ++asked === 3);
    expect(asked).toBe(3);
  });

  it("waits also for what is answered later, and takes that answer and not the promise of it", async () => {
    let asked = 0;
    await until(async () => ++asked === 2);
    expect(asked).toBe(2);
  });

  it("fails when that never holds, and says what it waited for as the test wrote it", async () => {
    const events: string[] = [];
    const waiting = until(() => events.includes("merged"));
    await expect(waiting).rejects.toThrow(
      /^What the test waited for did not happen in 10000 turns: \(\) => events\.includes\("merged"\)$/,
    );
  });
});
