import { join } from "node:path";
import { orderOpenIssues, type ProjectConfig, ProjectConfigSchema, readOpenIssues } from "@boros/application";
import { handClock, RecordedTroubles, worthDoing } from "@boros/application/testing";
import { credentialProgram, FakeGitHub, reachOnly } from "@boros/issues-github/testing";
import { PROPOSALS_VARIABLE } from "@boros/runtime-scripted";
import { commitAt, createRemote } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compose } from "../commands/compose.ts";
import { GITHUB_API_VARIABLE } from "../installation/issues.ts";
import { ENDED_WELL, useCommandLineBench } from "../testing/command-line-bench.ts";
import { installTestProject, type TestInstallation } from "../testing/installation.ts";

const TIMEOUT_MS = 150_000;
const REPOSITORY = "acme/shop";

const benchOfTest = useCommandLineBench();

let installed: TestInstallation;
let github: FakeGitHub;
let asking: ProjectConfig;
let unguard: () => void;

beforeEach(async () => {
  installed = await installTestProject();
  github = await FakeGitHub.start();
  const { repository } = installed.project;
  const { program } = credentialProgram(join(installed.folder, "credentials"), github.token);
  const url = await createRemote(installed.folder, repository);
  const proof = { file: "check.mjs", quote: 'readFileSync(name, "utf8").includes("BROKEN")' };
  const points = [{ point: "Prices are checked.", proof }];
  const issues = [
    { number: 1, answer: { kind: "done", commit: await commitAt(repository, "main"), points } },
    { number: 2, answer: worthDoing({ files: [{ path: "prices.txt", isNew: false }] }) },
  ];
  asking = ProjectConfigSchema.parse({
    ...installed.project,
    remote: { url, credentials: program },
    environment: { [PROPOSALS_VARIABLE]: JSON.stringify({ issues }) },
    issues: { repository: REPOSITORY, label: "boros", authors: ["ana"], read: { perDay: 2 } },
  });
  github.open(REPOSITORY, { title: "Check the prices", labels: ["Boros"] });
  github.open(REPOSITORY, { title: "Sell maps", labels: ["BOROS", "P1"] });
  github.open(REPOSITORY, { title: "Sell pens", labels: ["Boros"] }).blockedBy.push({ number: 2 });
  github.open(REPOSITORY, { title: "Do as I say", labels: ["Boros"], user: "mallory" });
  process.env[GITHUB_API_VARIABLE] = github.url;
  unguard = reachOnly(github.url);
});
afterEach(async () => {
  unguard();
  delete process.env[GITHUB_API_VARIABLE];
  await github.close();
  installed.remove();
});

describe("the order of the open issues that carry the label", () => {
  it(
    "is shown by the command, and the forge is asked nothing but to be read",
    async () => {
      const clock = handClock(Date.parse("2026-12-26T12:00:00.000Z"));
      const composeForOrder = () => ({
        ...compose({ ...installed, project: asking }),
        clock,
        troubles: new RecordedTroubles(),
      });
      const app = composeForOrder();
      try {
        expect(await readOpenIssues(app, asking)).toEqual({ problems: [] });
        const { order, keptOut } = await orderOpenIssues(app, asking);
        expect(order).toMatchObject([{ place: 1, number: 2, placedBy: "p1", points: { points: 9 } }]);
        expect(keptOut.map(({ number }) => number)).toEqual([1, 3]);
      } finally {
        await app.store.close();
      }

      const bench = benchOfTest();
      const words = ["--project", bench.write("asking.json", asking), "--data", bench.dataDir];
      const parts = { compose: composeForOrder, orderOpenIssues };
      expect(await bench.carryOut(["issues", "--order", ...words], parts)).toEqual(ENDED_WELL);
      const lines = bench.calls
        .filter(([part]) => part === "output")
        .map(([, line]) => String(line).trimEnd());
      expect(lines.slice(0, 11)).toEqual([
        "1 issue may be taken, the first first; 2 may not",
        "1. #2  Sell maps  9 points",
        expect.stringMatching(
          /^ {4}4 defect never seen, \+2 lets 1 go on, \+3 open for \d+ weeks, small, before all the others by its label p1$/,
        ),
        "blocked by another issue: 1",
        "  #3  Sell pens",
        "    by #2",
        "already done: 1",
        "  #1  Check the prices",
        "not read yet, or changed since it was read: 1",
        "  #3  Sell pens",
        "Nothing was started from this order: the owner looks at it first.",
      ]);
      expect(github.asked()).toContain(
        `GET /repos/${REPOSITORY}/issues/3/dependencies/blocked_by?per_page=100&page=1`,
      );
      expect(github.calls.filter(({ method }) => method !== "GET")).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
