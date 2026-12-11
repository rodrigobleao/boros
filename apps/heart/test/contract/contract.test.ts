import { readdirSync } from "node:fs";
import picomatch from "picomatch";
import { describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";
import { MemoryBackend } from "../../src/core/backend";
import { FakeIssues } from "../../src/github/fake-issues";
import unitConfig from "../../vitest.config";
import { fakeBackend } from "./fake";
import { borosProject, DISAGREEMENT_TITLE, fileDisagreement } from "./fix-card";
import { contractCard, contractProject, disagreements, runScenario } from "./scenario";
import { contractTarget, SKIP_MESSAGE } from "./target";
import contractConfig from "./vitest.config";

const project = contractProject("acme/sandbox");

describe("the GitHub contract suite (HEART-154)", () => {
  it("never runs in the unit tests", () => {
    const suites = readdirSync(import.meta.dirname).filter((f) => f.endsWith(".contract.ts"));
    expect(suites).toEqual(["github.contract.ts"]);
    const unitInclude = unitConfig.test?.include ?? configDefaults.include;
    const isUnit = picomatch(unitInclude);
    for (const f of suites) expect(isUnit(`test/contract/${f}`)).toBe(false);
    const isContract = picomatch(contractConfig.test?.include ?? []);
    for (const f of suites) expect(isContract(`test/contract/${f}`)).toBe(true);
  });

  it("is skipped with a clear message without its secret", () => {
    expect(contractTarget({})).toEqual({ skip: SKIP_MESSAGE });
    expect(SKIP_MESSAGE).toContain("BOROS_CONTRACT_TOKEN secret is not set");
    expect(
      contractTarget({
        BOROS_CONTRACT_TOKEN: "t",
        BOROS_CONTRACT_REPO: "acme/sandbox",
        BOROS_CONTRACT_FILE_REPO: "acme/boros",
      }),
    ).toEqual({ token: "t", sandbox: "acme/sandbox", fileRepo: "acme/boros" });
  });

  it("refuses a sandbox that is not owner/name", () => {
    expect(() =>
      contractTarget({
        BOROS_CONTRACT_TOKEN: "t",
        BOROS_CONTRACT_REPO: "sandbox",
        BOROS_CONTRACT_FILE_REPO: "a/b",
      }),
    ).toThrow("BOROS_CONTRACT_REPO must be owner/name");
  });

  it("finds no disagreement between two runs of the same port", async () => {
    const card = contractCard("CON-1");
    const a = await runScenario(fakeBackend(), project, card);
    const b = await runScenario(fakeBackend(), project, card);
    expect(a.map((o) => o.step)).toEqual([
      "create",
      "list after create",
      "move to in_progress",
      "rewrite title and acceptance",
      "comment",
      "cancel",
    ]);
    expect(a.filter((o) => o.why).map((o) => `${o.step}: ${o.why}`)).toEqual([]);
    expect(a.find((o) => o.step === "cancel")?.seen).toMatchObject({ status: "cancelled" });
    expect(disagreements(a, b)).toEqual([]);
  });

  it("names the step where GitHub gives back something else than the fake", async () => {
    const card = contractCard("CON-1");
    const fake = await runScenario(fakeBackend(), project, card);
    // A GitHub that drops title changes.
    const drifting = new FakeIssues();
    const update = drifting.updateIssue.bind(drifting);
    drifting.updateIssue = (repo, number, input) => update(repo, number, { ...input, title: undefined });
    const real = await runScenario(fakeBackend(drifting), project, card);
    const found = disagreements(fake, real);
    // The first step that differs is the rewrite; the later ones carry its title on.
    expect(found.map((d) => d.split(":")[0])).toEqual(["rewrite title and acceptance", "comment", "cancel"]);
    expect(found[0]).toMatch(/^rewrite title and acceptance: the fake gave .*\(edited\).*, GitHub gave /);
  });

  it("files one FIX card for a disagreement, and adds later runs to it while it is open", async () => {
    const backend = new MemoryBackend();
    const boros = borosProject("acme/boros");
    const first = await fileDisagreement(backend, boros, ["create: x"], "run 1");
    const second = await fileDisagreement(backend, boros, ["create: y"], "run 2");
    const cards = await backend.listCards(boros);
    expect(cards.filter((c) => c.title === DISAGREEMENT_TITLE)).toHaveLength(1);
    expect(first).toEqual({ filed: "FIX-1" });
    expect(second).toEqual({ joined: "FIX-1" });
    expect(cards[0]).toMatchObject({ type: "fix", status: "ready", repo: "boros" });
    expect(backend.comments.map((c) => c.body).join("\n")).toContain("- create: y");
  });

  it("files a new FIX card after the previous one closed, numbered after the existing ones", async () => {
    const backend = new MemoryBackend();
    const boros = borosProject("acme/boros");
    await fileDisagreement(backend, boros, ["create: x"], "run 1");
    const [card] = await backend.listCards(boros);
    if (!card) throw new Error("no card filed");
    await backend.setStatus(boros, card, "done");
    expect(await fileDisagreement(backend, boros, ["create: x"], "run 2")).toEqual({ filed: "FIX-2" });
  });
});
