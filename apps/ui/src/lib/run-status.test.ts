import type { IdleReason } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { idleReasonOf } from "./run-status";

const quota: IdleReason = { kind: "quota", label: "AI quota used up", detail: "resets at 18:00" };

describe("idleReasonOf", () => {
  it("returns the heart's reason for the project", () => {
    expect(idleReasonOf({ app: quota }, "app")).toBe(quota);
  });

  it("returns null when the heart gave none", () => {
    expect(idleReasonOf({ app: null }, "app")).toBeNull();
    expect(idleReasonOf(undefined, "app")).toBeNull();
    expect(idleReasonOf({ app: quota }, undefined)).toBeNull();
  });
});
