import type { QueueEntryView } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  approveLabel,
  batchRequest,
  drop,
  emptyChoice,
  isKept,
  keep,
  newWaiting,
  removalLabel,
  stateLabel,
} from "./approvals";

const entry = (card: string, extra: Partial<QueueEntryView> = {}): QueueEntryView => ({
  project: "app",
  card,
  title: `Card ${card}`,
  repo: "web",
  risk: "high",
  seq: 1,
  joinedAt: "2026-12-09T12:00:00Z",
  critical: false,
  dependsOn: [],
  files: [],
  diffSize: 1,
  pr: null,
  state: "approval",
  ...extra,
});
const waiting = [entry("APP-1"), entry("APP-2"), entry("APP-3")];

describe("an approval batch", () => {
  it("approves every waiting card by default", () => {
    expect(approveLabel(waiting, emptyChoice())).toBe("Approve 3 cards");
    expect(batchRequest(waiting, emptyChoice())).toEqual({
      approve: [
        { project: "app", card: "APP-1" },
        { project: "app", card: "APP-2" },
        { project: "app", card: "APP-3" },
      ],
      drop: [],
    });
  });

  it("excludes a dropped card from the batch and sends it back with the reason", () => {
    const choice = drop(emptyChoice(), "app/APP-2", "ready", " not now ");
    expect(isKept(choice, "app/APP-2")).toBe(false);
    expect(approveLabel(waiting, choice)).toBe("Approve 2 cards");
    expect(batchRequest(waiting, choice)).toEqual({
      approve: [
        { project: "app", card: "APP-1" },
        { project: "app", card: "APP-3" },
      ],
      drop: [{ project: "app", card: "APP-2", to: "ready", reason: "not now" }],
    });
  });

  it("keeps a card again after it was dropped", () => {
    const choice = keep(drop(emptyChoice(), "app/APP-1", "cancelled"), "app/APP-1");
    expect(approveLabel(waiting, choice)).toBe("Approve 3 cards");
  });

  it("says one card in the singular, and offers to drop all when nothing is kept", () => {
    expect(approveLabel([entry("APP-1")], emptyChoice())).toBe("Approve 1 card");
    expect(approveLabel([entry("APP-1")], drop(emptyChoice(), "app/APP-1"))).toBe("Drop all");
  });

  it("ignores drops of cards no longer waiting", () => {
    const choice = drop(emptyChoice(), "app/GONE-1");
    expect(batchRequest(waiting, choice).drop).toEqual([]);
  });
});

describe("the merge queue section", () => {
  it("says each card's live state", () => {
    expect(stateLabel({ state: "testing", note: "tested together: APP-1, APP-2" })).toBe(
      "CI running: tested together: APP-1, APP-2",
    );
    expect(stateLabel({ state: "queued" })).toBe("Queued");
  });

  it("says why a card left the queue", () => {
    expect(removalLabel({ outcome: "culprit", reason: "test failed" })).toBe(
      "Removed, it turned CI red: test failed",
    );
    expect(removalLabel({ outcome: "merged", reason: "merged" })).toBe("Merged");
  });

  it("opens the modal only for approvals the user has not seen", () => {
    const train = { waiting, queue: [], removed: [] };
    expect(newWaiting(train, new Set(["app/APP-1", "app/APP-2", "app/APP-3"]))).toBe(false);
    expect(newWaiting(train, new Set(["app/APP-1"]))).toBe(true);
  });
});
