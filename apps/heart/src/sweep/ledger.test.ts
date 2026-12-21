import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { Db } from "../db/database";
import { SweepLedger } from "./ledger";

const brain = join(import.meta.dirname, "../../../../brain");

describe("the sweep ledger", () => {
  it("keeps a swept finding with who decided it and why", () => {
    const ledger = new SweepLedger(new Db(":memory:"), () => new Date("2026-12-10T12:00:00.000Z"));
    ledger.add(
      "app",
      "APP-1",
      { title: "Stale flag", path: "docs/ops.md", detail: "names --old" },
      { route: "sweep", decidedBy: "judge", reason: "only words drift", kind: "docs" },
    );
    expect(ledger.open("app")).toEqual([
      {
        id: 1,
        project: "app",
        card: "APP-1",
        title: "Stale flag",
        path: "docs/ops.md",
        detail: "names --old",
        kind: "docs",
        decidedBy: "judge",
        reason: "only words drift",
        status: "open",
        createdAt: "2026-12-10T12:00:00.000Z",
        sweepCard: null,
        failures: 0,
        outcomeReason: null,
        commit: null,
      },
    ]);
    expect(ledger.openCount("app")).toBe(1);
    expect(ledger.openCount("other")).toBe(0);
  });
});

describe("sweep settings", () => {
  it("are set in brain/defaults.yaml", () => {
    const defaults = YAML.parse(readFileSync(join(brain, "defaults.yaml"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(SettingsSchema.parse(defaults).sweep).toEqual({
      enabled: true,
      docPatterns: ["**/*.md", "**/*.mdx", "docs/**"],
      judge: true,
      maxOpenItems: 50,
      maxDetailChars: 800,
      cardMinItems: 8,
      cardMaxAgeDays: 3,
      cardMaxItems: 10,
      judgeAfterFailures: 2,
      cardsPerDay: 1,
    });
  });

  it("default when an older settings file has no sweep section", () => {
    const defaults = YAML.parse(readFileSync(join(brain, "defaults.yaml"), "utf8")) as Record<
      string,
      unknown
    >;
    const { sweep: _sweep, ...older } = defaults;
    expect(SettingsSchema.parse(older).sweep).toMatchObject({ enabled: true, maxOpenItems: 50 });
  });

  it("default the sweep card settings when a sweep section predates them", () => {
    const defaults = YAML.parse(readFileSync(join(brain, "defaults.yaml"), "utf8")) as Record<
      string,
      unknown
    >;
    const older = {
      ...defaults,
      sweep: { enabled: true, docPatterns: ["docs/**"], judge: true, maxOpenItems: 50, maxDetailChars: 800 },
    };
    expect(SettingsSchema.parse(older).sweep).toMatchObject({
      cardMinItems: 8,
      cardMaxAgeDays: 3,
      cardMaxItems: 10,
      judgeAfterFailures: 2,
    });
  });
});
