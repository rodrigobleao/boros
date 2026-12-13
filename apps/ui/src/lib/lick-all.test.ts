import { describe, expect, it, vi } from "vitest";
import { lickAllQuestion, startLickAllConfirmed } from "./lick-all";

describe("lick all confirmation", () => {
  it("asks the question for the lane before anything starts", () => {
    const start = vi.fn();
    const confirm = vi.fn(() => false);
    startLickAllConfirmed("near-term", start, confirm);
    expect(confirm).toHaveBeenCalledWith("Are you sure you want to lick all cards in the near-term lane?");
    expect(lickAllQuestion("long-term")).toBe(
      "Are you sure you want to lick all cards in the long-term lane?",
    );
  });

  it("does not start lick all when the user cancels", () => {
    const start = vi.fn();
    expect(startLickAllConfirmed("near-term", start, () => false)).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it("starts lick all for the lane when the user confirms", () => {
    const start = vi.fn();
    expect(startLickAllConfirmed("near-term", start, () => true)).toBe(true);
    expect(start).toHaveBeenCalledWith("near-term");
  });
});
