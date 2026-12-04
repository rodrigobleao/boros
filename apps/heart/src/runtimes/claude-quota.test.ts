import { describe, expect, it } from "vitest";
import { quotaRefusal } from "./claude";

describe("Claude quota refusals", () => {
  // 13:57 in Fortaleza (UTC-3) on 2026-12-04.
  const now = new Date("2026-12-04T16:57:00Z");

  it("reads the window and the reset time in the zone the message names", () => {
    expect(quotaRefusal("You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)", now)).toEqual({
      window: "session",
      resetsAt: "2026-12-04T19:50:00.000Z",
    });
  });

  it("rolls a reset time that already passed today over to tomorrow", () => {
    expect(quotaRefusal("You've hit your 5-hour limit · resets 9am (America/Fortaleza)", now)?.resetsAt).toBe(
      "2026-12-05T12:00:00.000Z",
    );
  });

  it("knows the weekly window, even without a reset time it can read", () => {
    expect(quotaRefusal("You've hit your weekly limit · resets Dec 10", now)).toEqual({
      window: "weekly",
      resetsAt: null,
    });
  });

  it("ignores anything else", () => {
    expect(quotaRefusal("Implemented the card. Tests pass.", now)).toBeNull();
    expect(quotaRefusal("error: error_during_execution", now)).toBeNull();
  });
});
