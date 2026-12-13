import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { describePreflight, preflight, specHoldReason } from "./preflight";

function card(p: Partial<Card> & { id: string }): Card {
  return {
    title: p.id,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: [`src/${p.id}/**`],
    tokenBudget: 300000,
    acceptance: ["works"],
    createdAt: "2026-12-01T00:00:00Z",
    ...p,
  };
}

describe("preflight", () => {
  it("finds nothing in a clean queue", () => {
    const result = preflight([
      card({ id: "A-1", status: "done", produces: ["contract:api@v1"] }),
      card({ id: "A-2", dependsOn: ["A-1"], consumes: ["contract:api@v1"] }),
      card({ id: "A-3", produces: ["contract:ui@v1"] }),
      card({ id: "A-4", status: "backlog", consumes: ["contract:ui@v1"], dependsOn: ["A-3"] }),
    ]);
    expect(result).toEqual({ problems: [], warnings: [] });
  });

  it("reports a dependency cycle among unfinished cards", () => {
    const result = preflight([
      card({ id: "A-1", dependsOn: ["A-3"] }),
      card({ id: "A-2", dependsOn: ["A-1"] }),
      card({ id: "A-3", dependsOn: ["A-2"] }),
    ]);
    expect(result.problems).toEqual([{ kind: "cycle", cards: ["A-1", "A-3", "A-2"] }]);
    expect(describePreflight(result).problems[0]).toBe("dependency cycle: A-1 → A-3 → A-2 → A-1");
  });

  it("reports a dependency on a cancelled card", () => {
    const result = preflight([
      card({ id: "A-1", status: "cancelled" }),
      card({ id: "A-2", dependsOn: ["A-1"] }),
    ]);
    expect(result.problems).toEqual([
      { kind: "missing_dependency", card: "A-2", dependsOn: "A-1", status: "cancelled" },
    ]);
    expect(describePreflight(result).problems[0]).toContain("A-2 depends on A-1");
  });

  it("reports a dependency on an unknown card", () => {
    const result = preflight([card({ id: "A-2", dependsOn: ["A-9"] })]);
    expect(result.problems).toEqual([
      { kind: "missing_dependency", card: "A-2", dependsOn: "A-9", status: "unknown" },
    ]);
  });

  it("reports a consumed contract that no unfinished or done card produces", () => {
    const result = preflight([
      card({ id: "A-1", status: "cancelled", produces: ["contract:api@v1"] }),
      card({ id: "A-2", consumes: ["contract:api@v1"] }),
    ]);
    expect(result.problems).toEqual([{ kind: "orphan_contract", card: "A-2", contract: "contract:api@v1" }]);
    expect(describePreflight(result).problems[0]).toContain("A-2 consumes contract:api@v1");
  });

  it("ignores finished cards when checking", () => {
    const result = preflight([
      card({ id: "A-1", status: "done", dependsOn: ["A-9"], consumes: ["contract:gone@v1"] }),
      card({ id: "A-2", status: "cancelled", dependsOn: ["A-2"] }),
    ]);
    expect(result.problems).toEqual([]);
  });

  it("warns about Ready cards with overlapping scopes and no dependency path, in queue order", () => {
    const result = preflight([
      card({ id: "A-2", writeScope: ["src/auth/reset/**"], createdAt: "2026-12-02T00:00:00Z" }),
      card({ id: "A-1", writeScope: ["src/auth/**"], createdAt: "2026-12-01T00:00:00Z" }),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.warnings).toEqual([{ kind: "scope_overlap", cards: ["A-1", "A-2"] }]);
    expect(describePreflight(result).warnings[0]).toContain("A-1 and A-2");
  });

  it("does not warn about overlapping cards linked by a dependency path", () => {
    const result = preflight([
      card({ id: "A-1", writeScope: ["src/auth/**"] }),
      card({ id: "A-2", status: "in_progress", dependsOn: ["A-1"], writeScope: ["src/other/**"] }),
      card({ id: "A-3", dependsOn: ["A-2"], writeScope: ["src/auth/reset/**"] }),
    ]);
    expect(result.warnings).toEqual([]);
  });
});

describe("specHoldReason", () => {
  const spec = { dir: "specs/001-albums", phase: "US1" };

  it("holds a spec-backed card whose spec is not on the default branch", () => {
    expect(specHoldReason(card({ id: "APP-1", spec }), "missing")).toBe(
      "its spec specs/001-albums is not on web's default branch yet: it starts once the spec's docs pull request merges",
    );
  });

  it("holds a spec-backed card while it is not known whether its spec is there", () => {
    expect(specHoldReason(card({ id: "APP-1", spec }), "unknown")).toBe(
      "boros is checking whether its spec specs/001-albums is on web's default branch",
    );
  });

  it("lets a spec-backed card start once its spec is on the default branch", () => {
    expect(specHoldReason(card({ id: "APP-1", spec }), "merged")).toBeNull();
  });

  it("never holds a card without a spec", () => {
    expect(specHoldReason(card({ id: "APP-1" }), "missing")).toBeNull();
  });
});
