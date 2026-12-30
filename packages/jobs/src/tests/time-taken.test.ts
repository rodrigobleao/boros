import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExecResultSchema } from "../exec.ts";
import { startMeasuringTimeTaken } from "../time-taken.ts";

describe("the time that a command took", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["2001-01-01T00:00:00Z", "2099-01-01T00:00:00Z"])(
    "is the time that passed, also when the time of the machine is set meanwhile",
    (timeOfMachine) => {
      vi.advanceTimersByTime(700);
      const measureTimeTakenMs = startMeasuringTimeTaken();
      vi.advanceTimersByTime(1_200);
      vi.setSystemTime(new Date(timeOfMachine));
      vi.advanceTimersByTime(34);

      expect(measureTimeTakenMs()).toBe(1_234);
    },
  );

  it("is told in whole milliseconds", () => {
    const now = vi.spyOn(performance, "now").mockReturnValueOnce(10.25).mockReturnValueOnce(15);
    expect(startMeasuringTimeTaken()()).toBe(5);
    now.mockRestore();
  });
});

describe("the result of a command", () => {
  const ending = { exitCode: 0, timedOut: false };

  it("still reads when an older boros wrote it, with no time", () => {
    expect(ExecResultSchema.parse(ending)).toStrictEqual(ending);
  });

  it("holds a time of whole milliseconds that is not below zero, and no other", () => {
    for (const tookMs of [0, 1, 180_000])
      expect(ExecResultSchema.parse({ ...ending, tookMs })).toStrictEqual({ ...ending, tookMs });
    for (const tookMs of [-1, 1.5, "1", null])
      expect(ExecResultSchema.safeParse({ ...ending, tookMs }).success).toBe(false);
  });
});
