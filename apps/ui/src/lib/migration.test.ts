import type { CardMigration } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { migrationLine, migrationRefetchMs } from "./migration";

const now = Date.parse("2026-12-08T10:00:00Z");
const running: CardMigration = { project: "app", total: 30, done: 12, failures: [], retryAt: null };

describe("card storage migration", () => {
  it("shows how far a running migration is", () => {
    expect(migrationLine(running, now)).toBe("app: moving cards to GitHub fields, 12 of 30");
  });

  it("shows the failures and when they are retried", () => {
    const failed = {
      ...running,
      done: 29,
      failures: [{ card: "APP-5", error: "boom" }],
      retryAt: "2026-12-08T10:03:30Z",
    };
    expect(migrationLine(failed, now)).toBe(
      "app: moving cards to GitHub fields, 29 of 30 · 1 failed · retrying in 4 min",
    );
  });

  it("asks the heart often only while a migration is under way", () => {
    expect(migrationRefetchMs([running])).toBeLessThan(migrationRefetchMs([]));
  });
});
