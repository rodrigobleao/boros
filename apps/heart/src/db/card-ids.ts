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
          const area = areaOf(wish);
          id = `${area}-${(highest.get(area) ?? 0) + 1}`;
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
