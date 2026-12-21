import type { Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { SweepItem } from "./ledger";
import { areaOf, dueSweeps } from "./trigger";

const settings: Settings["sweep"] = {
  enabled: true,
  docPatterns: ["docs/**"],
  judge: true,
  maxOpenItems: 50,
  maxDetailChars: 800,
  cardMinItems: 8,
  cardMaxAgeDays: 3,
  cardMaxItems: 10,
  judgeAfterFailures: 2,
  cardsPerDay: 1,
};

const now = new Date("2026-12-11T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

function items(n: number, path: string, createdAt = hoursAgo(1), from = 1): SweepItem[] {
  return Array.from({ length: n }, (_, i) => ({
    id: from + i,
    project: "app",
    card: "APP-1",
    title: `Item ${from + i}`,
    path,
    detail: "stale",
    kind: "docs",
    decidedBy: "rule",
    reason: "docs",
    status: "open",
    createdAt,
    sweepCard: null,
    failures: 0,
    outcomeReason: null,
    commit: null,
  }));
}

const byArea = (i: SweepItem) => areaOf(i.path);

describe("sweep areas", () => {
  it("are the file's folder two levels deep, or the root", () => {
    expect(areaOf("apps/heart/src/heart.ts")).toBe("apps/heart");
    expect(areaOf("docs/adr/0001-x.md")).toBe("docs/adr");
    expect(areaOf("docs/glossary.md")).toBe("docs");
    expect(areaOf("README.md")).toBe(".");
  });
});

describe("sweep card triggers", () => {
  it("creates one sweep card once an area has cardMinItems open items", () => {
    const due = dueSweeps(items(8, "docs/a.md"), byArea, new Set(), settings, now);
    expect(due).toHaveLength(1);
    expect(due[0]?.area).toBe("docs");
    expect(due[0]?.items.map((i) => i.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(due[0]?.why).toContain("8 open items");
  });

  it("waits while an area has fewer items and none is old", () => {
    expect(dueSweeps(items(7, "docs/a.md"), byArea, new Set(), settings, now)).toEqual([]);
  });

  it("creates a sweep card for an area whose oldest item is cardMaxAgeDays old", () => {
    const old = [...items(1, "docs/a.md", hoursAgo(72)), ...items(1, "docs/b.md", hoursAgo(1), 2)];
    const due = dueSweeps(old, byArea, new Set(), settings, now);
    expect(due.map((d) => d.items.map((i) => i.id))).toEqual([[1, 2]]);
    expect(due[0]?.why).toContain("3 days old");
  });

  it("takes at most cardMaxItems items, oldest first", () => {
    const many = [...items(5, "docs/a.md", hoursAgo(2), 1), ...items(7, "docs/b.md", hoursAgo(5), 6)];
    const due = dueSweeps(many, byArea, new Set(), settings, now);
    expect(due[0]?.items.map((i) => i.id)).toEqual([6, 7, 8, 9, 10, 11, 12, 1, 2, 3]);
  });

  it("never creates one for an area whose sweep card is open", () => {
    expect(dueSweeps(items(9, "docs/a.md"), byArea, new Set(["docs"]), settings, now)).toEqual([]);
  });

  it("keeps areas apart: one card per area that is due", () => {
    const mixed = [...items(8, "docs/a.md"), ...items(3, "apps/ui/x.ts", hoursAgo(1), 20)];
    expect(dueSweeps(mixed, byArea, new Set(), settings, now).map((d) => d.area)).toEqual(["docs"]);
  });

  it("follows the settings", () => {
    const fewer = { ...settings, cardMinItems: 2, cardMaxItems: 1 };
    const due = dueSweeps(items(2, "docs/a.md"), byArea, new Set(), fewer, now);
    expect(due[0]?.items.map((i) => i.id)).toEqual([1]);
  });
});

describe("the daily sweep upkeep (boros#1703)", () => {
  const several = () => [
    ...items(8, "docs/a.md", hoursAgo(5), 1),
    ...items(9, "apps/ui/x.ts", hoursAgo(2), 20),
    ...items(8, "apps/heart/y.ts", hoursAgo(1), 40),
  ];

  it("creates one sweep card a day that covers every area due", () => {
    const due = dueSweeps(several(), byArea, new Set(), settings, now);
    expect(due).toHaveLength(1);
    expect(due[0]?.areas).toEqual(["docs", "apps/ui", "apps/heart"]);
    expect(due[0]?.items.map((i) => i.id)).toEqual([1, 20, 40, 2, 21, 41, 3, 22, 42, 4]);
    expect(due[0]?.why).toContain("apps/ui: 9 open items");
  });

  it("creates no sweep card once the project got its card of the day", () => {
    expect(dueSweeps(several(), byArea, new Set(), settings, now, { madeToday: 1 })).toEqual([]);
  });

  it("gives every area due a place on the card when more areas are due than cardMaxItems", () => {
    const due = dueSweeps(several(), byArea, new Set(), { ...settings, cardMaxItems: 2 }, now);
    expect(due[0]?.items.map((i) => i.id)).toEqual([1, 20, 40]);
  });

  it("makes one card per repository, oldest first, up to sweep.cardsPerDay", () => {
    const groupOf = (area: string) => (area.startsWith("docs") ? "docs-repo" : "code-repo");
    const one = dueSweeps(several(), byArea, new Set(), settings, now, { madeToday: 0, groupOf });
    expect(one.map((d) => d.areas)).toEqual([["docs"]]);
    const two = dueSweeps(several(), byArea, new Set(), { ...settings, cardsPerDay: 2 }, now, {
      madeToday: 0,
      groupOf,
    });
    expect(two.map((d) => d.areas)).toEqual([["docs"], ["apps/ui", "apps/heart"]]);
  });
});
