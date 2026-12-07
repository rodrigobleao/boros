import { describe, expect, it } from "vitest";
import { step } from "./steps";

describe("a broken step of the path", () => {
  it("fails naming the step and why", async () => {
    await expect(
      step("send eat", async () => {
        throw new Error("no card is ready");
      }),
    ).rejects.toThrow('e2e step "send eat" failed: no card is ready');
  });

  it("fails naming the step when it hangs", async () => {
    await expect(step("send eat", () => new Promise<never>(() => {}), 10)).rejects.toThrow(
      'e2e step "send eat" failed: timed out after 10 ms',
    );
  });
});
