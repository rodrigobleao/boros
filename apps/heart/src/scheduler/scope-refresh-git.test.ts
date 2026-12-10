import { describe, expect, it } from "vitest";
import { refreshScope } from "./scope-refresh";
import { GitScopeHistory } from "./scope-refresh-git";
import { lines, tempRepo, text } from "./scope-refresh-testing";

const since = "2026-01-01T00:00:00Z";

describe("reading what merges did to a write scope's paths (FIX-107)", () => {
  it("finds the modules a file was split into while it stayed as wiring", async () => {
    const r = tempRepo("refresh-split");
    r.write("src/heart.ts", text(lines("wiring", 4), lines("alpha", 15), lines("beta", 15)));
    const planned = r.commit("init");
    r.write("src/heart.ts", text(lines("wiring", 4)));
    r.write("src/heart/alpha.ts", text(lines("alpha", 15)));
    r.write("src/heart/beta.ts", text(lines("beta", 15)));
    r.write("src/other.ts", text(lines("other", 10)));
    r.commit("split heart.ts");
    const history = await GitScopeHistory.open(r.dir, { ref: "main", sinceSha: planned, sinceDate: since });
    const fate = await history.fate("src/heart.ts");
    expect(fate.kind).toBe("split");
    expect(fate.kind === "split" && [...fate.into].sort()).toEqual([
      "src/heart/alpha.ts",
      "src/heart/beta.ts",
    ]);
  });

  it("follows a file deleted by a split to every module that took its content", async () => {
    const r = tempRepo("refresh-moved");
    r.write("src/big.ts", text(lines("alpha", 15), lines("beta", 15)));
    const planned = r.commit("init");
    r.remove("src/big.ts");
    r.write("src/big/alpha.ts", text(lines("alpha", 15)));
    r.write("src/big/beta.ts", text(lines("beta", 15)));
    r.commit("split big.ts");
    const history = await GitScopeHistory.open(r.dir, { ref: "main", sinceSha: planned, sinceDate: since });
    const fate = await history.fate("src/big.ts");
    expect(fate.kind).toBe("moved");
    expect(fate.kind === "moved" && [...fate.to].sort()).toEqual(["src/big/alpha.ts", "src/big/beta.ts"]);
  });

  it("follows a renamed file to its new name, also when a later merge moved it again", async () => {
    const r = tempRepo("refresh-rename");
    r.write("src/a.ts", text(lines("alpha", 10)));
    const planned = r.commit("init");
    r.git("mv", "src/a.ts", "src/b.ts");
    r.commit("rename");
    r.git("mv", "src/b.ts", "src/c.ts");
    r.commit("rename again");
    const history = await GitScopeHistory.open(r.dir, { ref: "main", sinceSha: planned, sinceDate: since });
    expect(await history.fate("src/a.ts")).toEqual({ kind: "moved", to: ["src/c.ts"] });
  });

  it("says a file deleted with no successor is deleted", async () => {
    const r = tempRepo("refresh-deleted");
    r.write("src/gone.ts", text(lines("gone", 10)));
    r.write("src/keep.ts", text(lines("keep", 10)));
    const planned = r.commit("init");
    r.remove("src/gone.ts");
    r.write("src/unrelated.ts", text(lines("unrelated", 10)));
    r.commit("delete");
    const history = await GitScopeHistory.open(r.dir, { ref: "main", sinceSha: planned, sinceDate: since });
    expect(await history.fate("src/gone.ts")).toEqual({ kind: "deleted" });
    expect(await history.fate("src/keep.ts")).toEqual({ kind: "unchanged" });
  });

  it("names the candidates when a deleted file's content went nowhere clearly", async () => {
    const r = tempRepo("refresh-ambiguous");
    r.write("src/mixed.ts", text(lines("alpha", 10)));
    const planned = r.commit("init");
    r.remove("src/mixed.ts");
    r.write("src/part.ts", text(lines("alpha", 3), lines("fresh", 7)));
    r.commit("rewrite");
    const history = await GitScopeHistory.open(r.dir, { ref: "main", sinceSha: planned, sinceDate: since });
    expect(await history.fate("src/mixed.ts")).toEqual({ kind: "ambiguous", candidates: ["src/part.ts"] });
  });

  it("treats a path missing since before the card was planned as a file the card creates", async () => {
    const r = tempRepo("refresh-new");
    r.write("src/old.ts", text(lines("old", 10)));
    r.commit("init");
    r.remove("src/old.ts");
    r.write("src/x.ts", text(lines("x", 10)));
    const planned = r.commit("delete before planning");
    r.write("src/y.ts", text(lines("y", 10)));
    r.commit("later");
    const history = await GitScopeHistory.open(r.dir, { ref: "main", sinceSha: planned, sinceDate: since });
    expect(await history.fate("src/old.ts")).toEqual({ kind: "new" });
    expect(await history.fate("src/never.ts")).toEqual({ kind: "new" });
  });

  it("knows a changelog a release assembles from fragments", async () => {
    const r = tempRepo("refresh-changelog");
    r.write("brain/CHANGELOG.md", "# Changelog\n");
    r.write("brain/changelog.d/A-1.md", "### Added\n- a\n");
    r.write("CHANGELOG.md", "# Changelog\n");
    r.commit("init");
    const history = await GitScopeHistory.open(r.dir, { ref: "main", sinceSha: null, sinceDate: since });
    expect(history.assembled("brain/CHANGELOG.md")).toBe(true);
    expect(history.assembled("CHANGELOG.md")).toBe(false);
    expect(history.assembled("brain/rules.md")).toBe(false);
  });

  it("gives a card that names a registry split into numbered migrations a new-migration pattern (FIX-134)", async () => {
    const r = tempRepo("refresh-migrations");
    r.write("src/db/migrations.ts", text(lines("init", 15), lines("cards", 15)));
    r.write("src/db/migrations/0001-old.ts", text(lines("old", 10)));
    const planned = r.commit("init");
    r.write("src/db/migrations.ts", text(lines("registry", 3)));
    r.write("src/db/migrations/0002-init.ts", text(lines("init", 15)));
    r.write("src/db/migrations/0003-cards.ts", text(lines("cards", 15)));
    r.commit("one file per migration");
    const history = await GitScopeHistory.open(r.dir, { ref: "main", sinceSha: planned, sinceDate: since });
    const refreshed = await refreshScope(["src/db/migrations.ts"], "web", history, new Set(), "fix-9");
    expect(refreshed.scope).toEqual(["src/db/migrations.ts", "src/db/migrations/*-fix-9.ts"]);
  });
});
