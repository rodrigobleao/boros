import type { ActivityRow } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { activityPath, isFiltered, mergePages, NO_FILTERS, rowCard } from "./activity";

const row = (seq: number, card: string | null = null): ActivityRow => ({
  seq,
  at: "2026-01-01T00:00:00.000Z",
  kind: "card.status_changed",
  card,
  actor: "heart",
  severity: "info",
  text: "x",
});

describe("the activity request", () => {
  it("asks for everything without filters", () => {
    expect(activityPath("app", NO_FILTERS)).toBe("/api/projects/app/activity");
  });

  it("sends the card, kind and severity filters and the page cursor", () => {
    const path = activityPath("app", { card: " app#1 ", kind: "incident.changed", severity: "critical" }, 40);
    const q = new URLSearchParams(path.split("?")[1]);
    expect(Object.fromEntries(q)).toEqual({
      card: "app#1",
      kind: "incident.changed",
      severity: "critical",
      before: "40",
    });
  });

  it("knows when a filter is set", () => {
    expect(isFiltered(NO_FILTERS)).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, severity: "warning" })).toBe(true);
  });
});

describe("the activity list", () => {
  it("merges pages newest first without a row twice", () => {
    const rows = mergePages([
      { rows: [row(5), row(4)], next: 4 },
      { rows: [row(4), row(3)], next: null },
    ]);
    expect(rows.map((r) => r.seq)).toEqual([5, 4, 3]);
  });

  it("opens the row's card, and nothing for a system row", () => {
    expect(rowCard(row(1, "app#7"))).toBe("app#7");
    expect(rowCard(row(2))).toBeNull();
  });
});
