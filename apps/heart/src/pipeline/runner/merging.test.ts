import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp";
import type { Migration } from "../../db/migrations/migration";
import { Git } from "../../git";
import { bringUpToDate, resolutionChanges } from "./merging";

/** A repository laid out like boros's: a registry next to a folder of numbered migrations. */
function repo() {
  const dir = tempDir("merging");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
  const write = (files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
  };
  const commit = (files: Record<string, string>, message: string) => {
    write(files);
    git("add", "-A");
    git("commit", "-qm", message);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  commit(
    {
      "db/migrations/migration.ts": "export interface Migration { version: number; sql: string }\n",
      "db/migrations/0001-items.ts": migration(1, "CREATE TABLE items (id INTEGER PRIMARY KEY);"),
      "db/migrations/0002-tags.ts": migration(2, "CREATE TABLE tags (id INTEGER PRIMARY KEY);"),
      "db/migrations.ts": registry([1, "items"], [2, "tags"]),
    },
    "init",
  );
  return { dir, git, write, commit };
}

function migration(version: number, sql: string): string {
  return `import type { Migration } from "./migration";\n\nexport const migration: Migration = {\n  version: ${version},\n  sql: \`${sql}\`,\n};\n`;
}

function registry(...entries: Array<[number, string]>): string {
  const imports = entries.map(
    ([n, name]) => `import { migration as m${n} } from "./migrations/${String(n).padStart(4, "0")}-${name}";`,
  );
  return `${imports.join("\n")}\nimport type { Migration } from "./migrations/migration";\n\nexport const MIGRATIONS: Migration[] = [\n${entries.map(([n]) => `  m${n},`).join("\n")}\n];\n`;
}

/** A card adds one migration on its own branch, numbered after the highest on main when it started. */
function card(r: ReturnType<typeof repo>, branch: string, name: string, sql: string) {
  r.git("checkout", "-q", "-b", branch, "main");
  const registryText = readFileSync(join(r.dir, "db/migrations.ts"), "utf8");
  r.commit(
    {
      [`db/migrations/0003-${name}.ts`]: migration(3, sql),
      "db/migrations.ts": registryText
        .replace(
          "import type { Migration }",
          `import { migration as m3 } from "./migrations/0003-${name}";\nimport type { Migration }`,
        )
        .replace("  m2,\n", "  m2,\n  m3,\n"),
    },
    `feat(${branch}): add ${name}`,
  );
  r.git("checkout", "-q", "main");
}

/** Merge a card the way the heart does: bring it up to date on main inside the lock, then squash it into main. */
async function merge(r: ReturnType<typeof repo>, branch: string) {
  r.git("checkout", "-q", branch);
  const up = await bringUpToDate(new Git(r.dir), r.dir, "main", `feat(${branch}): card`);
  r.git("checkout", "-q", "main");
  r.git("merge", "-q", "--squash", branch);
  r.git("commit", "-qm", `feat(${branch}): merged`);
  return up;
}

/** The registry of main as it stands, loaded from a copy so every state is a fresh module. */
async function registryAt(r: ReturnType<typeof repo>): Promise<Migration[]> {
  const copy = tempDir("registry");
  cpSync(join(r.dir, "db"), join(copy, "db"), { recursive: true });
  const mod = (await import(pathToFileURL(join(copy, "db/migrations.ts")).href)) as {
    MIGRATIONS: Migration[];
  };
  return mod.MIGRATIONS;
}

/** Apply the pending migrations as Db.migrate does: each version above the database's, in order, once. */
function migrate(db: DatabaseSync, migrations: Migration[]): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const current = (
    db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get() as { v: number }
  ).v;
  for (const m of migrations.filter((x) => x.version > current)) {
    db.exec(m.sql);
    db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(m.version, "now");
  }
}

const tables = (db: DatabaseSync) =>
  (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
      name: string;
    }>
  )
    .map((t) => t.name)
    .filter((n) => n !== "schema_migrations");

describe("migrations numbered at merge (FIX-108)", () => {
  it("gives two cards' migrations consecutive numbers in merge order, and both databases migrate", async () => {
    const r = repo();
    card(r, "metrics", "metrics", "CREATE TABLE metrics (id INTEGER PRIMARY KEY);");
    card(r, "baseline", "baseline", "CREATE TABLE baseline (id INTEGER PRIMARY KEY);");
    // A database of main as it was before either card merged.
    const existing = new DatabaseSync(":memory:");
    migrate(existing, await registryAt(r));

    expect(await merge(r, "baseline")).toEqual({ ok: true, renumbered: [] });
    expect(await merge(r, "metrics")).toEqual({
      ok: true,
      renumbered: [{ from: "db/migrations/0003-metrics.ts", to: "db/migrations/0004-metrics.ts" }],
    });

    expect(readdirSync(join(r.dir, "db/migrations")).sort()).toEqual([
      "0001-items.ts",
      "0002-tags.ts",
      "0003-baseline.ts",
      "0004-metrics.ts",
      "migration.ts",
    ]);
    expect(readFileSync(join(r.dir, "db/migrations.ts"), "utf8")).toBe(
      registry([1, "items"], [2, "tags"], [3, "baseline"], [4, "metrics"]),
    );
    const merged = await registryAt(r);
    expect(merged.map((m) => m.version)).toEqual([1, 2, 3, 4]);

    const fresh = new DatabaseSync(":memory:");
    migrate(fresh, merged);
    migrate(existing, merged);
    for (const db of [fresh, existing]) {
      expect(tables(db)).toEqual(["baseline", "items", "metrics", "tags"]);
      expect(db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()).toEqual({ v: 4 });
    }
  });

  it("leaves a branch whose migrations already follow main's untouched", async () => {
    const r = repo();
    card(r, "metrics", "metrics", "CREATE TABLE metrics (id INTEGER PRIMARY KEY);");
    const before = r.git("rev-parse", "metrics");
    r.git("checkout", "-q", "metrics");
    expect(await bringUpToDate(new Git(r.dir), r.dir, "main", "unused")).toEqual({
      ok: true,
      renumbered: [],
    });
    expect(r.git("rev-parse", "HEAD")).toBe(before);
  });

  it("refuses a branch that still conflicts on another file", async () => {
    const r = repo();
    r.git("checkout", "-q", "-b", "a", "main");
    r.commit({ "db/note.md": "a\n" }, "a");
    r.git("checkout", "-q", "main");
    r.commit({ "db/note.md": "main\n" }, "main");
    r.git("checkout", "-q", "a");
    expect(await bringUpToDate(new Git(r.dir), r.dir, "main", "a")).toEqual({
      ok: false,
      why: "conflict",
      conflicts: ["db/note.md"],
    });
    expect(r.git("status", "--porcelain")).toBe("");
  });

  it("merges a branch whose plain rebase conflicts once squashed into one commit (FIX-238)", async () => {
    const r = repo();
    r.git("checkout", "-q", "-b", "a", "main");
    r.commit({ "db/note.md": "draft\n" }, "a: draft");
    r.git("rm", "-q", "db/note.md");
    r.commit({ "db/card.md": "card\n" }, "a: drop the draft");
    r.git("checkout", "-q", "main");
    r.commit({ "db/note.md": "main\n" }, "main");
    r.git("checkout", "-q", "a");
    expect(await bringUpToDate(new Git(r.dir), r.dir, "main", "feat(A-1): card")).toEqual({
      ok: true,
      renumbered: [],
    });
    expect(r.git("rev-list", "--count", "main..HEAD")).toBe("1");
    expect(r.git("log", "-1", "--format=%s")).toBe("feat(A-1): card");
    expect(r.git("show", "HEAD:db/note.md")).toBe("main");
    expect(r.git("show", "HEAD:db/card.md")).toBe("card");
  });
});

describe("the files a conflict resolution changed (FIX-238)", () => {
  /** A card and main that both rewrite db/note.md; the card also adds db/card.md. */
  function conflicting() {
    const r = repo();
    r.git("checkout", "-q", "-b", "a", "main");
    r.commit({ "db/note.md": "card\n", "db/card.md": "card\n" }, "a");
    r.git("checkout", "-q", "main");
    r.commit({ "db/note.md": "main\n", "db/other.md": "other\n" }, "main");
    const card = r.git("rev-parse", "a");
    r.git("checkout", "-q", "--detach", "main");
    return { r, card };
  }

  it("is empty when the resolution changes only the conflicted files", async () => {
    const { r, card } = conflicting();
    r.commit({ "db/note.md": "main\ncard\n", "db/card.md": "card\n" }, "resolved");
    expect(await resolutionChanges(new Git(r.dir), card, "main")).toEqual([]);
  });

  it("names the files the resolution changed beyond the conflicts", async () => {
    const { r, card } = conflicting();
    r.commit(
      { "db/note.md": "main\ncard\n", "db/card.md": "card\n", "db/other.md": "rewritten\n" },
      "resolved",
    );
    expect(await resolutionChanges(new Git(r.dir), card, "main")).toEqual(["db/other.md"]);
  });
});
