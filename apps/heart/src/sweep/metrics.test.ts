import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { SweepLedger } from "./ledger";
import { digestSweep, sweepMetrics } from "./metrics";

const NOW = new Date("2026-12-10T12:00:00.000Z");

/** A ledger whose items are recorded at `at`, and a way to record merged cards in the digest. */
function setup() {
  const db = new Db(":memory:");
  let at = NOW;
  const ledger = new SweepLedger(db, () => at);
  const add = (title: string, when = NOW) => {
    at = when;
    return ledger.add(
      "app",
      "APP-1",
      { title, path: `docs/${title}.md`, detail: "stale" },
      { route: "sweep", decidedBy: "rule", reason: "docs", kind: "docs" },
    );
  };
  const merged = (card: string, when = NOW) =>
    db.run(
      "INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES ('app', 'merged', ?, ?, ?, '', ?)",
      card,
      card,
      card,
      when.toISOString(),
    );
  return { db, ledger, add, merged };
}

describe("the sweep metrics (HEART-126)", () => {
  it("counts findings per card merged in the last 7 days", () => {
    const t = setup();
    const old = new Date("2026-12-01T00:00:00.000Z");
    t.add("a");
    t.add("b");
    t.add("c");
    t.add("old", old);
    t.merged("APP-2");
    t.merged("APP-3");
    t.merged("APP-OLD", old);
    expect(sweepMetrics(t.db, "app", NOW)).toMatchObject({
      findings: 3,
      merged: 2,
      findingsPerMergedCard: 1.5,
    });
  });

  it("counts items per sweep card and the share of ended items that were obsolete", () => {
    const t = setup();
    const [a, b, c, d] = ["a", "b", "c", "d"].map((x) => t.add(x).id);
    t.ledger.take("app", [a ?? 0, b ?? 0, c ?? 0], "SWEEP-1");
    t.ledger.take("app", [d ?? 0], "SWEEP-2");
    t.ledger.close("app", a ?? 0, "done", "merged");
    t.ledger.close("app", b ?? 0, "done", "merged");
    t.ledger.close("app", c ?? 0, "obsolete", "gone");
    t.ledger.close("app", d ?? 0, "promoted", "too big");
    expect(sweepMetrics(t.db, "app", NOW)).toMatchObject({
      sweeps: 2,
      sweptItems: 4,
      itemsPerSweep: 2,
      ended: 4,
      obsolete: 1,
      obsoleteShare: 0.25,
    });
  });

  it("gives no ratio with nothing to divide by", () => {
    expect(sweepMetrics(setup().db, "app", NOW)).toMatchObject({
      findingsPerMergedCard: null,
      itemsPerSweep: null,
      obsoleteShare: null,
    });
  });

  it("lists only the open items in the digest's sweep section", () => {
    const t = setup();
    const a = t.add("a");
    const b = t.add("b");
    t.ledger.close("app", a.id, "obsolete", "gone");
    expect(digestSweep(t.db, t.ledger, "app", NOW).open).toEqual([
      {
        id: b.id,
        title: "b",
        path: "docs/b.md",
        detail: "stale",
        kind: "docs",
        card: "APP-1",
        reason: "docs",
        failures: 0,
        createdAt: NOW.toISOString(),
      },
    ]);
  });
});
