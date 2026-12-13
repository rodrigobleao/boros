import { parseCardRef, type Resolution, resolveCardRef } from "@boros/shared";
import type { Db } from "./database";

const NUMBERED = /^([A-Z][A-Z0-9]*)-(\d+)$/;

/** The area of a requested id: `WEB` of `WEB-3` and of the placeholder `WEB-?1`. */
function areaOf(wanted: string): string {
  return wanted.slice(0, wanted.indexOf("-"));
}

/**
 * The heart's registry of card ids. An id is reserved in one transaction before its issue exists, so two writers
 * that read the same board never get the same id.
 */
export class CardIds {
  constructor(private readonly db: Db) {}

  /**
   * Reserve one id for each wanted one, in order. `AREA-N` is kept when it is free; a taken one and a placeholder
   * (`AREA-?…`, `AREA-?`) get the area's next number. `existing` are the ids the board has.
   */
  assign(project: string, existing: Iterable<string>, wanted: string[]): string[] {
    return this.db.tx(() => {
      const taken = new Set([
        ...existing,
        ...this.db
          .all<{ id: string }>(
            "SELECT id FROM cards WHERE project = ? UNION SELECT id FROM card_ids WHERE project = ?",
            project,
            project,
          )
          .map((r) => r.id),
      ]);
      const highest = new Map<string, number>();
      const count = (id: string): void => {
        const [, area, n] = NUMBERED.exec(id) ?? [];
        if (area) highest.set(area, Math.max(highest.get(area) ?? 0, Number(n)));
      };
      for (const id of taken) count(id);
      // Free ids are kept first, so that a placeholder never takes one of them.
      const kept = wanted.map((id) => {
        if (!NUMBERED.test(id) || taken.has(id)) return null;
        taken.add(id);
        count(id);
        return id;
      });
      return wanted.map((wish, i) => {
        let id = kept[i];
        if (!id) {
          // Never an id already taken (FIX-1152): `highest` only counts `AREA-N` ids, so an area it cannot read
          // (`repo#12-?` from an issue reference) would otherwise give every placeholder the same number.
          const area = areaOf(wish);
          let n = (highest.get(area) ?? 0) + 1;
          while (taken.has(`${area}-${n}`)) n++;
          id = `${area}-${n}`;
          taken.add(id);
          count(id);
        }
        this.db.run("INSERT INTO card_ids (project, id) VALUES (?, ?)", project, id);
        return id;
      });
    });
  }

  /** Give back ids no issue was created for. */
  release(project: string, ids: string[]): void {
    for (const id of ids) this.db.run("DELETE FROM card_ids WHERE project = ? AND id = ?", project, id);
  }
}

/**
 * Old card ids (ADR 0035). A card created before ADR 0035 has an `AREA-N` id, and the heart stored its state under that
 * id (sessions, leases, decisions, `<kind>:<project>/<id>` keys…). The first time the board shows such a card under its
 * issue reference, everything stored under the old id moves to the new one, so the card keeps working; the old id
 * stays recorded as its alias. The append-only event log keeps the old id.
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

  /**
   * The card a reference names (`#12`, `web#12`, or an old `AREA-N` id), among the project's `cards`: an old id
   * resolves through a card's own alias or, once the heart moved it, through the stored alias. An unknown reference,
   * or a bare `#12` two repositories have, is rejected with a reason.
   */
  resolve<T extends { id: string; alias?: string | undefined }>(
    project: string,
    cards: readonly T[],
    text: string,
  ): Resolution<T> {
    const found = resolveCardRef(cards, text);
    if (found.ok) return found;
    const ref = parseCardRef(text);
    if (ref?.kind !== "legacy") return found;
    const id = this.idOf(project, ref.id);
    const card = id === null ? undefined : cards.find((c) => c.id === id);
    return card ? { ok: true, card } : found;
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
