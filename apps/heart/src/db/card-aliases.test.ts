import { describe, expect, it } from "vitest";
import { CardAliases } from "./card-aliases";
import { Db } from "./database";

function stored(): Db {
  const db = new Db(":memory:");
  db.run(
    "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'WEB-3', '[]', 'now'), ('other', 'WEB-3', '[]', 'now')",
  );
  db.kvSet("branch:app/WEB-3", "feat/WEB-3-reset");
  db.kvSet("taps:app/WEB-3/2026-12-01T00:00:00.000Z/x", "1");
  db.kvSet("branch:app/WEB-30", "feat/WEB-30-other");
  return db;
}

describe("card aliases", () => {
  it("moves what was stored under an old id to the card's issue reference, once", () => {
    const db = stored();
    const aliases = new CardAliases(db);
    expect(aliases.adopt("app", [{ id: "web#12", alias: "WEB-3" }])).toEqual(["WEB-3"]);
    expect(db.kvGet("branch:app/web#12")).toBe("feat/WEB-3-reset");
    expect(db.kvGet("taps:app/web#12/2026-12-01T00:00:00.000Z/x")).toBe("1");
    expect(db.kvGet("branch:app/WEB-30")).toBe("feat/WEB-30-other");
    expect(db.all("SELECT project, card_id FROM leases ORDER BY project")).toEqual([
      { project: "app", card_id: "web#12" },
      { project: "other", card_id: "WEB-3" },
    ]);
    expect(aliases.idOf("app", "WEB-3")).toBe("web#12");
    expect(aliases.adopt("app", [{ id: "web#12", alias: "WEB-3" }])).toEqual([]);
  });

  it("leaves cards without an alias alone", () => {
    const db = stored();
    expect(new CardAliases(db).adopt("app", [{ id: "web#13" }])).toEqual([]);
    expect(db.kvGet("branch:app/WEB-3")).toBe("feat/WEB-3-reset");
  });
});
