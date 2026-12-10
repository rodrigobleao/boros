import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Git } from "../git";
import { integrateOnto } from "../pipeline/recovery";
import { addedMigrations, isRegistry, numberedMigration, renumberText } from "./migration-numbering";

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

describe("migrations inherited from a commit since squash-merged (FIX-179)", () => {
  const MAIN = "db/migrations/0023-main.ts";
  const OTHER = "db/migrations/0024-other.ts";
  const OWN = "db/migrations/0025-card.ts";

  /** Laid out as db/migrations.ts is: the imports, a doc comment, then one array entry per line. */
  function registry(...added: string[]): string {
    const paths = ["db/migrations/0021-first.ts", "db/migrations/0022-second.ts", ...added];
    const numbers = paths.map((p) => numberedMigration(p)?.number);
    return [
      ...paths.map((p, i) => `import { migration as m${numbers[i]} } from "./${p.slice("db/".length, -3)}";`),
      "",
      "/**",
      " * Every migration, in the order they are applied.",
      " */",
      "export const MIGRATIONS = [",
      ...numbers.map((n) => `  m${n},`),
      "];",
      "",
    ].join("\n");
  }

  function migration(path: string, sql = ""): string {
    return `export const migration = { version: ${numberedMigration(path)?.number}, sql: "${sql}" };\n`;
  }

  /**
   * main holds 0023; `other` adds 0024 and its registry line, then reworks it; `card` starts from `other` and adds
   * `work`; main squash-merges `other`. Leaves `card` checked out.
   */
  function inherited(work: Record<string, string>) {
    const dir = tempDir("inherited");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@t");
    mkdirSync(join(dir, "db/migrations"), { recursive: true });
    const commit = (files: Record<string, string>, message: string) => {
      for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
      git("add", "-A");
      git("commit", "-qm", message);
    };
    commit({ [MAIN]: migration(MAIN), "db/migrations.ts": registry(MAIN) }, "init");
    git("checkout", "-q", "-b", "other");
    commit({ [OTHER]: migration(OTHER), "db/migrations.ts": registry(MAIN, OTHER) }, "other migration");
    // A second commit, so the squash is not patch-equal to a commit the rebase could simply skip.
    commit({ [OTHER]: migration(OTHER, "reviewed") }, "other review fix");
    git("checkout", "-q", "-b", "card");
    commit(work, "card work");
    git("checkout", "-q", "main");
    git("merge", "-q", "--squash", "other");
    git("commit", "-qm", "feat(APP-1): other");
    git("checkout", "-q", "card");
    return { dir, git, read: (file: string) => readFileSync(join(dir, file), "utf8") };
  }

  const cases: Array<{ name: string; work: Record<string, string>; own: string[] }> = [
    { name: "without its own migration", work: { "b.ts": "card\n" }, own: [] },
    {
      name: "with its own migration",
      work: { [OWN]: migration(OWN), "db/migrations.ts": registry(MAIN, OTHER, OWN) },
      own: [OWN],
    },
  ];

  describe.each(cases)("on a card $name", ({ work, own }) => {
    it("does not count the inherited migration as added by the branch", async () => {
      const r = inherited(work);
      const added = await addedMigrations(new Git(r.dir), "main");
      expect(added.map((m) => m.path)).toEqual(own);
    });

    it("integrates onto main renaming nothing and listing each migration once", async () => {
      const r = inherited(work);
      const step = await integrateOnto(new Git(r.dir), r.dir, "main", "feat(APP-2): card");
      expect(step.renumbered).toEqual([]);
      expect(step.conflicts).toEqual([]);
      expect(r.git("ls-files", "db/migrations").split("\n")).toEqual([MAIN, OTHER, ...own]);
      expect(r.read("db/migrations.ts")).toBe(registry(MAIN, OTHER, ...own));
      expect(r.git("merge-base", "--is-ancestor", "main", "HEAD")).toBe("");
    });
  });
});
