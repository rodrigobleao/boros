import { describe, expect, it } from "vitest";
import { evolve, isUnfinished, unreadable } from "../../index.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { planned, start, told } from "../../testing/telling.ts";

describe("whether a stream is unfinished, as the kernel answers it to those who use it", () => {
  it("is so for a stream with work ahead of it: one that is ready, and one that is running", () => {
    const ready = planned();
    const running = told(TEST_POLICY, ready, start).after;
    expect([ready.status, running.status]).toEqual(["ready", "running"]);
    expect([isUnfinished(ready), isUnfinished(running)]).toEqual([true, true]);
  });

  it("is not so for a stream whose log holds an event that cannot follow the ones before it", () => {
    const stopped = evolve(planned(), { type: "StreamResumed" });
    expect(stopped).toMatchObject({ status: "inconsistent", event: "StreamResumed" });
    expect(isUnfinished(stopped)).toBe(false);
  });

  it("is not so for a stream whose log holds an event that cannot be read", () => {
    const stopped = unreadable(planned());
    expect(stopped).toMatchObject({ status: "inconsistent", event: undefined });
    expect(isUnfinished(stopped)).toBe(false);
  });
});
