import { describe, expect, it } from "vitest";
import { loadCases } from "./case";
import { extractCase } from "./extract";
import { card, git, setupProject } from "./extract.fixture";
import { evalBrief } from "./run";
import { seedSuite, subsetSizes } from "./seed";

async function withMerged(count: number) {
  const t = setupProject();
  for (let i = 1; i <= count; i++) await t.merged(`APP-${i}`);
  return t;
}

describe("seeding the eval suite", () => {
  it("marks about 30% as holdout and 5 other cases as smoke, in one commit", async () => {
    const t = await withMerged(17);
    await seedSuite(t.source);
    const cases = loadCases(t.evalsDir);
    expect(cases).toHaveLength(17);
    expect(cases.filter((c) => c.holdout)).toHaveLength(5);
    expect(cases.filter((c) => c.smoke)).toHaveLength(5);
    expect(cases.filter((c) => c.smoke && c.holdout)).toEqual([]);
    expect(git(t.evalsDir, "status", "--porcelain")).toBe("");
    expect(git(t.evalsDir, "rev-list", "--count", "HEAD")).toBe("2");
  });

  it("selects the 30 latest merges when more qualify", async () => {
    const t = await withMerged(32);
    const { cases } = await seedSuite(t.source);
    expect(cases).toHaveLength(30);
    const ids = cases.map((c) => c.id);
    expect(ids).not.toContain("APP-1");
    expect(ids).not.toContain("APP-2");
  });

  it("selects only done cards whose merge added tests, and says why others were skipped", async () => {
    const t = await withMerged(15);
    await t.add(card("APP-90"));
    t.commit("feat(APP-90): no test", { "src/n.ts": "n\n" });
    await t.add(card("APP-91"));
    t.commit("refactor(APP-91): only removes", { "src/APP-1.test.ts": "" });
    await t.add(card("APP-92", { status: "ready" }));
    const { cases, skipped } = await seedSuite(t.source);
    expect(cases).toHaveLength(15);
    expect(cases.filter((c) => ["APP-90", "APP-91", "APP-92"].includes(c.id))).toEqual([]);
    expect(skipped.map((s) => s.card).sort()).toEqual(["APP-90", "APP-91"]);
  });

  it("never selects a card already present as a case, and keeps its flags", async () => {
    const t = await withMerged(16);
    await extractCase(t.source, "APP-3");
    const { cases } = await seedSuite(t.source);
    expect(cases.map((c) => c.id)).not.toContain("APP-3");
    expect(cases).toHaveLength(15);
    const suite = loadCases(t.evalsDir);
    expect(suite).toHaveLength(16);
    expect(suite.find((c) => c.id === "APP-3")).toMatchObject({ holdout: false, smoke: false });
    expect(suite.filter((c) => c.smoke)).toHaveLength(5);
    expect(suite.filter((c) => c.holdout)).toHaveLength(5);
  });

  it("writes nothing when fewer than 15 cards qualify", async () => {
    const t = await withMerged(14);
    await expect(seedSuite(t.source)).rejects.toThrow(/14.*15/);
    expect(loadCases(t.evalsDir)).toEqual([]);
  });

  it("puts no hidden test content in any case's task text", async () => {
    const t = await withMerged(15);
    await t.add(card("APP-80", { acceptance: ['expect(secretValueOf("APP-80")).toBe("hidden-APP-80");'] }));
    t.commit("feat(APP-80): quoted", {
      "src/q.test.ts": 'expect(secretValueOf("APP-80")).toBe("hidden-APP-80");\n',
    });
    const { skipped } = await seedSuite(t.source);
    expect(skipped.map((s) => s.card)).toEqual(["APP-80"]);
    const cases = loadCases(t.evalsDir);
    const hidden = cases.flatMap((c) => c.hiddenTests.map((h) => h.content.trim()));
    for (const c of cases) for (const content of hidden) expect(evalBrief(c)).not.toContain(content);
  });
});

describe("subset sizes", () => {
  it.each([
    [15, 5],
    [20, 6],
    [30, 9],
  ])("holds out about 30%% of %i cases", (total, holdout) => {
    expect(subsetSizes(total, [])).toEqual({ holdout, smoke: 5 });
  });

  it("holds out at least 4", () => {
    expect(subsetSizes(10, []).holdout).toBe(4);
  });
});
