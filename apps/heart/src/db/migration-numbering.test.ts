import { describe, expect, it } from "vitest";
import { isRegistry, numberedMigration, renumberText } from "./migration-numbering";

describe("numbered migration files", () => {
  it("reads the folder, number and name of a numbered migration", () => {
    expect(numberedMigration("apps/heart/src/db/migrations/0020-metrics.ts")).toEqual({
      path: "apps/heart/src/db/migrations/0020-metrics.ts",
      folder: "apps/heart/src/db/migrations",
      number: 20,
      digits: "0020",
      rest: "metrics.ts",
    });
    expect(numberedMigration("migrations/0001-initial.sql")?.folder).toBe("migrations");
  });

  it("ignores files that are not numbered migrations", () => {
    for (const path of [
      "apps/heart/src/db/migrations/migration.ts",
      "apps/heart/src/db/migrations.ts",
      "app/migrations/0005_add_field.py",
      "prisma/migrations/20261208_init/migration.sql",
    ])
      expect([path, numberedMigration(path)]).toEqual([path, null]);
  });

  it("recognises a registry only next to a folder of numbered migrations", () => {
    const tracked = ["db/migrations.ts", "db/migrations/0001-initial.ts", "other/migrations.ts"];
    expect(isRegistry("db/migrations.ts", tracked)).toBe(true);
    expect(isRegistry("other/migrations.ts", tracked)).toBe(false);
    expect(isRegistry("db/migrations/0001-initial.ts", tracked)).toBe(false);
  });
});

describe("renumbering a migration's text", () => {
  const renames = [
    { from: "db/migrations/0020-metrics.ts", to: "db/migrations/0021-metrics.ts" },
    { from: "db/migrations/0021-baseline.ts", to: "db/migrations/0022-baseline.ts" },
  ];

  it("renames the registry's imports and bindings without renaming twice", () => {
    const registry = [
      'import { migration as m19 } from "./migrations/0019-window";',
      'import { migration as m20 } from "./migrations/0020-metrics";',
      'import { migration as m21 } from "./migrations/0021-baseline";',
      "export const MIGRATIONS = [m19, m20, m21];",
    ].join("\n");
    expect(renumberText(registry, renames, "registry")).toBe(
      [
        'import { migration as m19 } from "./migrations/0019-window";',
        'import { migration as m21 } from "./migrations/0021-metrics";',
        'import { migration as m22 } from "./migrations/0022-baseline";',
        "export const MIGRATIONS = [m19, m21, m22];",
      ].join("\n"),
    );
  });

  it("moves a migration's version", () => {
    const file = "export const migration = { version: 20, sql: `CREATE TABLE t (v INTEGER)` };";
    expect(renumberText(file, renames, "migration")).toBe(
      "export const migration = { version: 21, sql: `CREATE TABLE t (v INTEGER)` };",
    );
  });

  it("only renames the stems in other files", () => {
    const test = 'import { migration } from "./migrations/0020-metrics"; const version = 20;';
    expect(renumberText(test, renames, "other")).toBe(
      'import { migration } from "./migrations/0021-metrics"; const version = 20;',
    );
  });
});
