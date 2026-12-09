import type { Db } from "./database";

/**
 * Old card ids (ADR 0035). A card created before it had an `AREA-N` id, and the heart stored its state under that id
 * (sessions, leases, decisions, `<kind>:<project>/<id>` keys…). The first time the board shows such a card under its
 * issue reference, everything stored under the old id moves to the new one, so the card keeps working; the old id
 * stays recorded as its alias.
 */
export class CardAliases {
  private tables: string[] | null = null;

  constructor(private readonly db: Db) {}

  /**
   * Move the stored state of each card with an alias not moved yet. Runs inside the caller's transaction (Db.tx
   * cannot nest). Returns the aliases it moved.
   */
  adopt(project: string, cards: ReadonlyArray<{ id: string; alias?: string | undefined }>): string[] {
    const known = new Set(
      this.db
        .all<{ alias: string }>("SELECT alias FROM card_aliases WHERE project = ?", project)
        .map((r) => r.alias),
    );
    const moved: string[] = [];
    for (const { id, alias } of cards) {
      if (!alias || alias === id || known.has(alias)) continue;
      this.move(project, alias, id);
      this.db.run("INSERT INTO card_aliases (project, alias, id) VALUES (?, ?, ?)", project, alias, id);
      known.add(alias);
      moved.push(alias);
    }
    return moved;
  }

  /** The card id an old id moved to, or null. */
  idOf(project: string, alias: string): string | null {
    return (
      this.db.get<{ id: string }>(
        "SELECT id FROM card_aliases WHERE project = ? AND alias = ?",
        project,
        alias,
      )?.id ?? null
    );
  }

  private move(project: string, alias: string, id: string): void {
    // A row already stored under the new id wins; the old one is left behind, unread.
    for (const table of this.cardTables())
      this.db.run(
        `UPDATE OR IGNORE "${table}" SET card_id = ? WHERE project = ? AND card_id = ?`,
        id,
        project,
        alias,
      );
    const exact = `%:${project}/${alias}`;
    const nested = `%:${project}/${alias}/%`;
    const keys = this.db.all<{ key: string }>(
      "SELECT key FROM kv WHERE key LIKE ? OR key LIKE ?",
      exact,
      nested,
    );
    const marker = `:${project}/${alias}`;
    for (const { key } of keys) {
      const at = key.indexOf(marker);
      const rest = key.slice(at + marker.length);
      if (at < 0 || (rest !== "" && !rest.startsWith("/"))) continue;
      const renamed = `${key.slice(0, at)}:${project}/${id}${rest}`;
      this.db.run("UPDATE OR IGNORE kv SET key = ? WHERE key = ?", renamed, key);
    }
  }

  /** Every table that keys rows by project and card id. */
  private cardTables(): string[] {
    if (this.tables) return this.tables;
    const names = this.db
      .all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .map((r) => r.name);
    this.tables = names.filter((name) => {
      const columns = this.db.all<{ name: string }>(`PRAGMA table_info("${name}")`).map((c) => c.name);
      return columns.includes("project") && columns.includes("card_id");
    });
    return this.tables;
  }
}
