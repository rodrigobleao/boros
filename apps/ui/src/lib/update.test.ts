import { describe, expect, it } from "vitest";
import { clockTime, updateLine } from "./update";

const at = new Date(2026, 11, 8, 14, 5).toISOString();

describe("updateLine", () => {
  it("says nothing when no update is due", () => {
    expect(updateLine(null)).toBeNull();
    expect(updateLine(undefined)).toBeNull();
  });

  it("shows when batched merges apply and how many there are", () => {
    expect(updateLine({ state: "batched", applyAt: at, merges: 3 })).toBe(
      "update batched: applies at 14:05 (3 merges)",
    );
    expect(updateLine({ state: "batched", applyAt: at, merges: 1 })).toBe(
      "update batched: applies at 14:05 (1 merge)",
    );
  });

  it("shows a drain with its deadline", () => {
    expect(updateLine({ state: "draining", applyAt: at, merges: 0 })).toContain("before 14:05");
  });

  it("formats times on the device's clock with two digits", () => {
    expect(clockTime(new Date(2026, 0, 1, 9, 7).toISOString())).toBe("09:07");
  });
});
