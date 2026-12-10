import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { loadCases } from "./case";
import { extractCase } from "./extract";
import { card, git, setupProject } from "./extract.fixture";
import { evalBrief } from "./run";
import { seedSuite, subsetSizes } from "./seed";

/**
 * A project with `count` done cards, each merged as the fixture's `merged` does (a feature and its test), written
 * with one `git fast-import` instead of three git commands per merge: on a loaded CI runner every git process costs
 * about half a second, and 15 to 32 merges took most of the test's time (FIX-127).
 */
async function withMerged(count: number) {
  const t = setupProject();
  const blob = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  let stream = "";
  for (let i = 1; i <= count; i++) {
    const id = `APP-${i}`;
    await t.add(card(id));
    stream += `commit refs/heads/main\ncommitter t <t@t> ${1_700_000_000 + i} +0000\n${blob(`feat(${id}): add it`)}`;
    if (i === 1) stream += "from refs/heads/main^0\n";
    stream += `M 100644 inline src/${id}.ts\n${blob(`export const value = "${id}";\n`)}`;
    stream += `M 100644 inline src/${id}.test.ts\n${blob(`expect(secretValueOf("${id}")).toBe("hidden-${id}");\n`)}\n`;
  }
  execFileSync("git", ["fast-import", "--quiet"], {
    cwd: t.repo,
    input: stream,
    stdio: ["pipe", "pipe", "pipe"],
  });
  git(t.repo, "reset", "-q", "--hard");
  return t;
}

// Seeding reads every merge with real git (several processes per card): slow on a loaded CI runner.
describe("seeding the eval suite", { timeout: 180_000 }, () => {
  it("builds the same merges as the fixture", async () => {
    const t = await withMerged(2);
    const fixture = setupProject();
    await fixture.merged("APP-1");
    await fixture.merged("APP-2");
    const tree = (repo: string) => git(repo, "ls-tree", "-r", "HEAD");
    const subjects = (repo: string) => git(repo, "log", "--format=%s");
    expect(tree(t.repo)).toBe(tree(fixture.repo));
    expect(subjects(t.repo)).toBe(subjects(fixture.repo));
    expect(git(t.repo, "status", "--porcelain")).toBe("");
    expect(await t.backend.listCards(t.project)).toEqual(await fixture.backend.listCards(fixture.project));
  });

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
