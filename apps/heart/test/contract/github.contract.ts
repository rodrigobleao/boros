import { describe, expect, it } from "vitest";
import { GitHubBackend } from "../../src/core/backend";
import { GitHub } from "../../src/github/github";
import { fakeBackend } from "./fake";
import { borosProject, fileDisagreement } from "./fix-card";
import { contractCard, contractProject, disagreements, runScenario } from "./scenario";
import { contractTarget } from "./target";

/**
 * The GitHub contract suite (HEART-154): the scenario runs on the GitHub port backed by the fake and on the real GitHub
 * (a sandbox repository and its board). Scheduled in .github/workflows/github-contract.yml, never in unit tests: run it
 * with `pnpm test:contract`. Without its secret it is skipped and says why.
 */
const target = contractTarget(process.env);

if ("skip" in target) it.skip(target.skip, () => {});

describe.skipIf("skip" in target)("the GitHub port against GitHub", () => {
  it("does on GitHub what the fake does, or files one FIX card", async () => {
    if ("skip" in target) return;
    const run = process.env.GITHUB_RUN_ID ? `run ${process.env.GITHUB_RUN_ID}` : new Date().toISOString();
    const id = `CON-${process.env.GITHUB_RUN_NUMBER ?? Date.now()}`;
    const project = contractProject(target.sandbox);
    const card = contractCard(id);
    const fake = await runScenario(fakeBackend(), project, card);
    const gh = GitHub.withToken(target.token);
    const real = await runScenario(new GitHubBackend(async () => gh), project, card, { settleTries: 5 });
    const differences = disagreements(fake, real);
    if (differences.length > 0) {
      const filed = await fileDisagreement(
        new GitHubBackend(async () => gh),
        borosProject(target.fileRepo),
        differences,
        run,
      );
      console.error(`the fake and GitHub disagree: ${JSON.stringify(filed)}`);
    }
    expect(differences).toEqual([]);
  });
});
