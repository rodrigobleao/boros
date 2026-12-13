import { describe, expect, it } from "vitest";
import { StepDeadlines, StepTimeout } from "./deadline";

describe("release step deadlines (FIX-246)", () => {
  it("rejects a step that never answers once its timer runs out", async () => {
    const d = new StepDeadlines(Date.now, () => 20);
    const hung = d.step("merging release pull request #3", () => new Promise<never>(() => {}));
    await expect(hung).rejects.toBeInstanceOf(StepTimeout);
    await expect(hung).rejects.toThrow('"merging release pull request #3"');
    expect(d.current()).toBeNull();
  });

  it("is overdue on the heart's clock and abandons every step under way", async () => {
    const clock = { now: 0 };
    const d = new StepDeadlines(
      () => clock.now,
      () => 20 * 60_000,
    );
    const outer = d.step("waiting for the merge lock", () =>
      d.step("merging", () => new Promise<never>(() => {})),
    );
    clock.now = 20 * 60_000 - 1;
    expect(d.overdue()).toBeNull();
    clock.now = 20 * 60_000;
    expect(d.overdue()?.step).toBe("waiting for the merge lock");
    const epoch = d.epoch;
    expect(d.abandon()?.step).toBe("waiting for the merge lock");
    await expect(outer).rejects.toBeInstanceOf(StepTimeout);
    expect(d.epoch).toBe(epoch + 1);
    expect(d.current()).toBeNull();
  });

  it("returns the answer of a step within its deadline", async () => {
    const d = new StepDeadlines(Date.now, () => 60_000);
    expect(await d.step("reading main", async () => "abc")).toBe("abc");
    expect(d.current()).toBeNull();
  });
});
