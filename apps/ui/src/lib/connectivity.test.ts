import type { ConnectivityState } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { connectivityFrom, connectivityRefetchMs, offlineBanner } from "./connectivity";

const offline: ConnectivityState = {
  offlineSince: "2026-12-08T13:05:00.000Z",
  offlineSinceClock: "10:05",
  heldCards: 2,
  queuedWrites: 3,
};
const online: ConnectivityState = {
  offlineSince: null,
  offlineSinceClock: null,
  heldCards: 0,
  queuedWrites: 0,
};

describe("offlineBanner", () => {
  it("says since when boros is offline, what is held and what waits", () => {
    expect(offlineBanner(offline)).toBe(
      "Offline since 10:05: running cards are held (2) and nothing new starts, 3 GitHub write(s) wait. boros resumes by itself when the connection returns.",
    );
  });

  it("shows nothing while online or before the heart answered", () => {
    expect(offlineBanner(online)).toBeNull();
    expect(offlineBanner(undefined)).toBeNull();
  });

  it("formats the time itself when the heart gave none", () => {
    expect(offlineBanner({ ...offline, offlineSinceClock: null })).toMatch(/^Offline since \d\d:\d\d:/);
  });
});

describe("connectivity updates", () => {
  it("takes the state from a live message about the connection only", () => {
    expect(connectivityFrom({ type: "connectivity.updated", connectivity: offline })).toEqual(offline);
    expect(connectivityFrom({ type: "actions.updated" })).toBeNull();
  });

  it("refetches often only while offline", () => {
    expect(connectivityRefetchMs(offline)).toBeLessThan(connectivityRefetchMs(online));
  });
});
