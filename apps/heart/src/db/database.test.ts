import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "./database";
import { MIGRATIONS } from "./migrations";

describe("the indexes of migration 22", () => {
  it("are added to a database that has every earlier migration and rows, which keep", () => {
    const file = join(tempDir("indexes"), "state.db");
    const raw = new DatabaseSync(file);
    raw.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((m) => m.version < 22)) {
      raw.exec(m.sql);
      raw.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(m.version, "then");
    }
    raw.exec(
      "INSERT INTO sessions (id, project, kind, state, title, runtime, tier, role, started_at) VALUES ('s', 'app', 'fang', 'ended', 't', 'fake', 'standard', 'fang', '2026')",
    );
    raw.close();

    const db = new Db(file);
    expect(db.version()).toBe(MIGRATIONS.length);
    expect(db.all("SELECT id FROM sessions")).toHaveLength(1);
    const indexes = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'");
    expect(indexes.map((i) => i.name)).toEqual(
      expect.arrayContaining(["sessions_card", "llm_calls_at", "messages_user", "notifications_event_url"]),
    );
    db.close();
  });
});
