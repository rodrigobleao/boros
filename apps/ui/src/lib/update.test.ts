import type { FeastUpdate } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { clockTime, requestUpdateNow, shownAnswer, updateLine, updateNowButton, waitText } from "./update";

const at = new Date(2026, 11, 8, 14, 5).toISOString();
/** The device's clock in these tests: the same day, before `at`. */
const today = new Date(2026, 11, 8, 13, 30);

describe("updateLine", () => {
  it("says nothing when no update is due", () => {
    expect(updateLine(null)).toBeNull();
    expect(updateLine(undefined)).toBeNull();
  });

  it("shows when batched merges apply and how many there are", () => {
    expect(updateLine({ state: "batched", applyAt: at, merges: 3 }, today)).toBe(
      "update batched: applies at 14:05 (3 merges)",
    );
    expect(updateLine({ state: "batched", applyAt: at, merges: 1 }, today)).toBe(
      "update batched: applies at 14:05 (1 merge)",
    );
  });

  it("shows a drain with its deadline while it is still to come", () => {
    expect(updateLine({ state: "draining", applyAt: at, merges: 0 }, today)).toBe(
      "boros is updating itself: new cards wait; cards still running at 14:05 are checkpointed",
    );
  });

  it("never says small cards may still start during a drain", () => {
    const line = updateLine({ state: "draining", applyAt: at, merges: 0 }, today) ?? "";
    expect(line).not.toMatch(/small|except|end before/);
  });

  it("names what a drain past its deadline waits for and since when, never the past time as a future one", () => {
    const since = new Date(2026, 11, 8, 13, 35).toISOString();
    const later = new Date(2026, 11, 8, 15, 0);
    const line = updateLine(
      {
        state: "draining",
        applyAt: at,
        merges: 0,
        waitsFor: { work: ["boros/BOR-1", "a merge"], since, cardsStart: false },
      },
      later,
    );
    expect(line).toBe(
      "boros is updating itself: new cards wait; since 13:35 it waits for boros/BOR-1, a merge",
    );
    expect(line).not.toContain("14:05");
  });

  it("says new cards start meanwhile while an update past its deadline gives way to the work it waits for", () => {
    const since = new Date(2026, 11, 8, 13, 35).toISOString();
    const line = updateLine(
      {
        state: "draining",
        applyAt: at,
        merges: 0,
        waitsFor: { work: ["boros/BOR-1"], since, cardsStart: true },
      },
      new Date(2026, 11, 8, 14, 20),
    );
    expect(line).toBe("update pending: since 13:35 it waits for boros/BOR-1; new cards start meanwhile");
  });

  it("never shows a past drain deadline as a time to come, even without what it waits for", () => {
    const line =
      updateLine({ state: "draining", applyAt: at, merges: 0 }, new Date(2026, 11, 8, 15, 0)) ?? "";
    expect(line).toContain("past its 14:05 deadline");
    expect(line).not.toContain("checkpointed at");
    expect(line).not.toContain("running at 14:05");
  });

  it("shows the day with the time of a drain on another day than today", () => {
    const tomorrow = new Date(2026, 11, 9, 0, 10).toISOString();
    expect(
      updateLine({ state: "draining", applyAt: tomorrow, merges: 0 }, new Date(2026, 11, 8, 23, 50)),
    ).toBe(
      "boros is updating itself: new cards wait; cards still running at Wed 9 Dec 00:10 are checkpointed",
    );
    const since = new Date(2026, 11, 7, 23, 40).toISOString();
    expect(
      updateLine(
        {
          state: "draining",
          applyAt: at,
          merges: 0,
          waitsFor: { work: ["a merge"], since, cardsStart: false },
        },
        new Date(2026, 11, 8, 15, 0),
      ),
    ).toBe("boros is updating itself: new cards wait; since Mon 7 Dec 23:40 it waits for a merge");
  });

  it("formats times on the device's clock with two digits", () => {
    expect(clockTime(new Date(2026, 0, 1, 9, 7).toISOString())).toBe("09:07");
  });
});

const batch = (release: Omit<NonNullable<FeastUpdate["release"]>, "batch">): FeastUpdate => ({
  state: "batched",
  applyAt: at,
  merges: 2,
  release: { batch: "abc1234", ...release },
});

describe("updateLine past the batch window", () => {
  it("states that it waits for main's CI instead of a past time", () => {
    const until = new Date(2026, 11, 8, 14, 20).toISOString();
    expect(updateLine(batch({ requested: false, waiting: { reason: "main_ci", until } }))).toBe(
      "update batched (2 merges): waiting for main's CI to be green (next try at 14:20)",
    );
  });

  it("states that it waits for a retry or the release in progress", () => {
    const until = new Date(2026, 11, 8, 14, 20).toISOString();
    expect(updateLine(batch({ requested: false, waiting: { reason: "retry", until } }))).toBe(
      "update batched (2 merges): waiting for a retry after a failed step (next try at 14:20)",
    );
    expect(updateLine(batch({ requested: true, waiting: { reason: "in_progress" } }))).toBe(
      "update batched (2 merges): waiting for the release in progress",
    );
  });

  it("keeps the time while the window is open", () => {
    expect(updateLine(batch({ requested: false, waiting: null }), today)).toBe(
      "update batched: applies at 14:05 (2 merges)",
    );
  });
});

describe("updateNowButton", () => {
  it("offers Update now on a batched patch release", () => {
    expect(updateNowButton(batch({ requested: false, waiting: null }))).toEqual({
      label: "Update now",
      disabled: false,
    });
  });

  it("reads updating… and is disabled once requested, from anywhere", () => {
    expect(updateNowButton(batch({ requested: true, waiting: { reason: "starting" } }))).toEqual({
      label: "updating…",
      disabled: true,
    });
  });

  it("reads updating… and is disabled while this device's request is under way", () => {
    expect(updateNowButton(batch({ requested: false, waiting: null }), true)).toEqual({
      label: "updating…",
      disabled: true,
    });
  });

  it("shows no button without a patch release batch or during a drain", () => {
    expect(updateNowButton(null)).toBeNull();
    expect(updateNowButton({ state: "batched", applyAt: at, merges: 1 })).toBeNull();
    expect(updateNowButton({ state: "draining", applyAt: at, merges: 0 })).toBeNull();
  });
});

describe("requestUpdateNow", () => {
  it("posts to the heart and shows its reply", async () => {
    const posted: string[] = [];
    const r = await requestUpdateNow(async (path) => {
      posted.push(path);
      return { reply: "boros releases the batched update now" };
    }, "abc1234");
    expect(posted).toEqual(["/api/release/now"]);
    expect(r).toEqual({ ok: true, text: "boros releases the batched update now" });
  });

  it("names the batch the button was shown, so a late tap starts nothing for a replacement", async () => {
    const shown = batch({ requested: false, waiting: null });
    const bodies: { batch: string }[] = [];
    await requestUpdateNow(async (_path, body) => {
      bodies.push(body);
      return { reply: "This batch already went out or changed" };
    }, shown.release?.batch ?? "");
    expect(bodies).toEqual([{ batch: "abc1234" }]);
  });

  it("shows the heart's error", async () => {
    const r = await requestUpdateNow(async () => {
      throw new Error("no GitHub access");
    }, "abc1234");
    expect(r).toEqual({ ok: false, text: "no GitHub access" });
  });
});

describe("shownAnswer", () => {
  const answer = { text: "boros releases the batched update now", batch: "abc1234" };

  it("shows the answer while the batch it was asked for is on the board", () => {
    expect(shownAnswer(answer, batch({ requested: true, waiting: { reason: "starting" } }))).toBe(
      answer.text,
    );
  });

  it("drops the answer once that batch is gone, for a later batch or a drain", () => {
    const next = batch({ requested: false, waiting: null });
    expect(
      shownAnswer(answer, { ...next, release: { ...next.release, batch: "def5678" } } as FeastUpdate),
    ).toBeNull();
    expect(shownAnswer(answer, { state: "draining", applyAt: at, merges: 0 })).toBeNull();
    expect(shownAnswer(answer, null)).toBeNull();
  });
});

describe("waitText", () => {
  it("names the kill switch and an offline boros as holds", () => {
    expect(waitText({ reason: "kill_switch" })).toBe("held by the kill switch");
    expect(waitText({ reason: "offline" })).toBe("waiting for boros to be back online");
  });
});
