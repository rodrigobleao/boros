import { describe, expect, it } from "vitest";
import { describeChanges, refreshScope, type ScopeHistory } from "./scope-refresh";
import { fakeHistory } from "./scope-refresh-testing";

describe("refreshing a write scope (FIX-107)", () => {
  it("lists the successors of a file a merge split, keeping the file", async () => {
    const r = await refreshScope(
      ["src/heart.ts", "src/x.ts"],
      "web",
      fakeHistory({ "src/heart.ts": { kind: "split", into: ["src/heart/a.ts", "src/heart/b.ts"] } }),
    );
    expect(r.scope).toEqual(["src/heart.ts", "src/heart/a.ts", "src/heart/b.ts", "src/x.ts"]);
    expect(describeChanges(r.changes)).toEqual([
      "src/heart.ts: split by a merge, now also src/heart/a.ts, src/heart/b.ts",
    ]);
  });

  it("replaces a moved file with where its content went", async () => {
    const r = await refreshScope(
      ["src/runner.ts"],
      "web",
      fakeHistory({ "src/runner.ts": { kind: "moved", to: ["src/runner/run.ts"] } }),
    );
    expect(r.scope).toEqual(["src/runner/run.ts"]);
    expect(r.emptied).toBe(false);
  });

  it("drops a file a release assembles and a file deleted with no successor", async () => {
    const r = await refreshScope(
      ["brain/CHANGELOG.md", "src/gone.ts", "src/a.ts"],
      "web",
      fakeHistory({ "src/gone.ts": { kind: "deleted" } }, ["brain/CHANGELOG.md"]),
    );
    expect(r.scope).toEqual(["src/a.ts"]);
    expect(describeChanges(r.changes)).toEqual([
      "brain/CHANGELOG.md: dropped, a release assembles it from fragments",
      "src/gone.ts: dropped, a merge deleted it with no successor",
    ]);
  });

  it("keeps an ambiguous path for the judge and never adds its candidates", async () => {
    const r = await refreshScope(
      ["src/mixed.ts"],
      "web",
      fakeHistory({ "src/mixed.ts": { kind: "ambiguous", candidates: ["src/part.ts"] } }),
    );
    expect(r.scope).toEqual(["src/mixed.ts"]);
    expect(r.ambiguous).toEqual([{ path: "src/mixed.ts", candidates: ["src/part.ts"] }]);
  });

  it("says a card was emptied when every path it had is gone", async () => {
    const r = await refreshScope(["src/gone.ts"], "web", fakeHistory({ "src/gone.ts": { kind: "deleted" } }));
    expect(r.scope).toEqual([]);
    expect(r.emptied).toBe(true);
  });

  it("leaves globs, other repositories' paths and paths the judge kept as they are", async () => {
    const everythingGone = { kind: "deleted" } as const;
    const history: ScopeHistory = { fate: async () => everythingGone, assembled: () => false };
    const r = await refreshScope(
      ["src/**", "api:src/a.ts", "src/kept.ts"],
      "web",
      history,
      new Set(["src/kept.ts"]),
    );
    expect(r.scope).toEqual(["src/**", "api:src/a.ts", "src/kept.ts"]);
    expect(r.changes).toEqual([]);
  });

  it("keeps the repository prefix on the successors of a prefixed path", async () => {
    const r = await refreshScope(
      ["web:src/a.ts"],
      "web",
      fakeHistory({ "src/a.ts": { kind: "moved", to: ["src/b.ts"] } }),
    );
    expect(r.scope).toEqual(["web:src/b.ts"]);
  });

  it("adds a new-migration pattern, never the existing migrations, when a merge splits a registry", async () => {
    const r = await refreshScope(
      ["src/db/migrations.ts", "src/a.ts"],
      "web",
      fakeHistory({
        "src/db/migrations.ts": {
          kind: "split",
          into: ["src/db/migrations/0001-init.ts", "src/db/migrations/0002-cards.ts", "src/db/schema.ts"],
        },
      }),
      new Set(),
      "fix-9",
    );
    expect(r.scope).toEqual([
      "src/db/migrations.ts",
      "src/db/migrations/*-fix-9.ts",
      "src/db/schema.ts",
      "src/a.ts",
    ]);
  });

  it("keeps an existing migration a scope names explicitly", async () => {
    const r = await refreshScope(
      ["src/db/migrations/0002-cards.ts"],
      "web",
      fakeHistory({}),
      new Set(),
      "fix-9",
    );
    expect(r.scope).toEqual(["src/db/migrations/0002-cards.ts"]);
  });

  it("follows a renamed migration to its new number", async () => {
    const r = await refreshScope(
      ["src/db/migrations/0002-cards.ts"],
      "web",
      fakeHistory({
        "src/db/migrations/0002-cards.ts": { kind: "moved", to: ["src/db/migrations/0003-cards.ts"] },
      }),
    );
    expect(r.scope).toEqual(["src/db/migrations/0003-cards.ts"]);
  });
});
