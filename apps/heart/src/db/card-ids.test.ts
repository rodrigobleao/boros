import { describe, expect, it } from "vitest";
import { CardAliases, CardIds } from "./card-ids";
import { Db } from "./database";

const registry = () => new CardIds(new Db(":memory:"));

describe("card ids", () => {
  it("gives a placeholder the area's next number", () => {
    expect(registry().assign("app", ["WEB-4", "API-9"], ["WEB-?1", "WEB-?2", "DB-?1"])).toEqual([
      "WEB-5",
      "WEB-6",
      "DB-1",
    ]);
  });

  it("keeps a free id and never gives it to a placeholder", () => {
    expect(registry().assign("app", [], ["WEB-?1", "WEB-1"])).toEqual(["WEB-2", "WEB-1"]);
  });

  it("replaces a taken id with the area's next number", () => {
    expect(registry().assign("app", ["WEB-1", "WEB-3"], ["WEB-1"])).toEqual(["WEB-4"]);
  });

  it("never gives an id twice, even before the board has it", () => {
    const ids = registry();
    expect(ids.assign("app", [], ["WEB-?1"])).toEqual(["WEB-1"]);
    expect(ids.assign("app", [], ["WEB-?1"])).toEqual(["WEB-2"]);
  });

  it("numbers each project on its own", () => {
    const ids = registry();
    ids.assign("app", [], ["WEB-?1"]);
    expect(ids.assign("other", [], ["WEB-?1"])).toEqual(["WEB-1"]);
  });

  it("never gives a placeholder an id card_ids already holds, whatever its area looks like", () => {
    const db = new Db(":memory:");
    db.run("INSERT INTO card_ids (project, id) VALUES ('app', 'app#-1'), ('app', 'app#-2')");
    const ids = new CardIds(db);
    expect(ids.assign("app", [], ["app#-?", "app#-?"])).toEqual(["app#-3", "app#-4"]);
  });

  it("gives a released id again", () => {
    const ids = registry();
    ids.release("app", ids.assign("app", [], ["WEB-?1"]));
    expect(ids.assign("app", [], ["WEB-?1"])).toEqual(["WEB-1"]);
  });
});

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

describe("card references", () => {
  const web12 = { id: "web#12", alias: "WEB-3" };
  const api12 = { id: "api#12" };
  const api7 = { id: "api#7" };

  it("resolves #7, api#7 and a stored old id to the same card identity", () => {
    const aliases = new CardAliases(new Db(":memory:"));
    aliases.adopt("app", [{ id: "api#7", alias: "API-1" }]);
    // The board no longer shows the alias: only the stored one names the card.
    const cards = [web12, api12, api7];
    for (const ref of ["#7", "api#7", "API-1"])
      expect(aliases.resolve("app", cards, ref)).toEqual({ ok: true, card: api7 });
  });

  it("resolves an old id the card itself carries", () => {
    const aliases = new CardAliases(new Db(":memory:"));
    expect(aliases.resolve("app", [web12], "WEB-3")).toEqual({ ok: true, card: web12 });
    expect(aliases.resolve("app", [web12], "#12")).toEqual({ ok: true, card: web12 });
  });

  it("rejects an unknown reference with a reason", () => {
    const aliases = new CardAliases(new Db(":memory:"));
    expect(aliases.resolve("app", [web12], "web#99")).toEqual({ ok: false, reason: "no card web#99" });
    expect(aliases.resolve("app", [web12], "NOPE-1")).toEqual({ ok: false, reason: "no card NOPE-1" });
  });

  it("rejects a bare #12 that two repositories have, with a reason", () => {
    const r = new CardAliases(new Db(":memory:")).resolve("app", [web12, api12], "#12");
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/#12 is ambiguous: web#12 and api#12/) });
  });

  it("keeps each project's aliases apart", () => {
    const aliases = new CardAliases(new Db(":memory:"));
    aliases.adopt("other", [{ id: "api#7", alias: "API-1" }]);
    expect(aliases.resolve("app", [api7], "API-1").ok).toBe(false);
  });
});
