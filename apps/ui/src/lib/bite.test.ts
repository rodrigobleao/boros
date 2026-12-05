import { describe, expect, it } from "vitest";
import { biteNotice } from "./bite";

describe("the board's notice after a bite", () => {
  it("says nothing when the card started", () => {
    expect(biteNotice("Next: UI-12 Step-by-step form (feat, v1).")).toBeNull();
  });

  it("shows the heart's reason when the card cannot start", () => {
    expect(biteNotice("UI-12 cannot start yet: it waits for HEART-13 (ready).")).toBe(
      "UI-12 cannot start yet: it waits for HEART-13 (ready).",
    );
  });
});
