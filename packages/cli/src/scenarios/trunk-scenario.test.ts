import { join } from "node:path";
import { type Application, type ProjectConfig, ProjectConfigSchema, summaryOver } from "@boros/application";
import { GitHubChecks } from "@boros/issues-github";
import {
  answerChecksOf,
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
  SUITE_OF_A_BRANCH,
} from "@boros/issues-github/testing";
import { createRemote } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { GITHUB_API_VARIABLE } from "../installation/issues.ts";
import { summaryLines } from "../reports/summary.ts";
import { installTestProject, requestOf, type TestInstallation } from "../testing/installation.ts";

const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";
const ENTRY = /^ {2}books \(Sell books in the shop\.\) {2}commit [0-9a-f]{10}, /;

let installed: TestInstallation;
let github: FakeGitHub;
let helper: CredentialProgram;
let project: ProjectConfig;
let unguard: () => void;
let judged: string[];
let conclusionOfEachCheck: string[];
let checksOfTrunk: readonly object[] | undefined;

beforeEach(async () => {
  installed = await installTestProject();
  github = await FakeGitHub.start();
  helper = credentialProgram(join(installed.folder, "credentials"), github.token);
  const remote = await createRemote(installed.folder, installed.project.repository);
  judged = [];
  checksOfTrunk = undefined;
  github.answer = answerChecksOf(REPOSITORY, (commit) => {
    const conclusion =
      conclusionOfEachCheck[Math.min(judged.length, conclusionOfEachCheck.length - 1)] ?? "success";
    judged.push(commit);
    if (judged.length > 1 && checksOfTrunk) return checksOfTrunk;
    return conclusion === "none" ? [] : [{ id: judged.length, name: "verify", conclusion }];
  });
  project = ProjectConfigSchema.parse({
    ...installed.project,
    remote: { url: remote, credentials: helper.program },
    checks: { repository: REPOSITORY },
  });
  process.env[GITHUB_API_VARIABLE] = github.url;
  unguard = reachOnly(github.url);
});
afterEach(async () => {
  unguard();
  delete process.env[GITHUB_API_VARIABLE];
  await github.close();
  installed.remove();
});

const books = requestOf("books", { title: "Add the book model", path: "model.txt", content: "a book\n" });

function checksWithoutWaiting(): GitHubChecks {
  let clock = 0;
  const pause = async (ms: number) => {
    clock += ms;
  };
  return new GitHubChecks({ api: github.url, now: () => clock, pause });
}

async function entryLinesAfterWork(
  wire: (app: Application) => Application = (app) => app,
): Promise<string[]> {
  const app = wire(compose({ ...installed, project }));
  try {
    await submit(app, project, books);
    await work(app, installed.dataDir);
    const lines = summaryLines(await summaryOver(app, project, 1));
    return lines.filter((line) => ENTRY.test(line));
  } finally {
    await app.store.close();
  }
}

describe("the summary of a project whose checks run at its remote", () => {
  it(
    "shows an entry that the trunk was red after, with the check that refused it each time it was asked",
    async () => {
      conclusionOfEachCheck = ["success", "failure"];

      expect(await entryLinesAfterWork()).toEqual([
        expect.stringMatching(/, trunk red after it, gate verify$/),
      ]);
      expect(judged).toHaveLength(3);
    },
    TIMEOUT_MS,
  );

  it(
    "shows an entry that the trunk was green after, when its checks refused it once and then passed it",
    async () => {
      conclusionOfEachCheck = ["success", "failure", "success"];

      expect(await entryLinesAfterWork()).toEqual([expect.stringMatching(/, trunk green after it$/)]);
      expect(judged).toHaveLength(3);
    },
    TIMEOUT_MS,
  );

  it(
    "shows an entry whose trunk stood on an earlier run, with where that run is seen",
    async () => {
      conclusionOfEachCheck = ["success"];
      checksOfTrunk = [
        { name: "verify", conclusion: "success", check_suite: SUITE_OF_A_BRANCH },
        { name: "lookup", conclusion: "success" },
        { name: "stands on run 41", conclusion: "success" },
        { name: "verify", conclusion: "skipped" },
      ];

      expect(await entryLinesAfterWork()).toEqual([
        expect.stringMatching(
          /, trunk green after it, stands on an earlier run at https:\/\/github\.com\/acme\/shop\/actions\/runs\/41$/,
        ),
      ]);
      expect(judged).toHaveLength(2);
    },
    TIMEOUT_MS,
  );

  it(
    "shows an entry whose trunk was not read, neither green nor red, when no check was started on it",
    async () => {
      conclusionOfEachCheck = ["success", "none"];

      const lines = await entryLinesAfterWork((app) => ({ ...app, checks: checksWithoutWaiting() }));
      expect(lines).toEqual([expect.stringMatching(/, trunk not read after it$/)]);
      expect(judged.length).toBeGreaterThan(1);
    },
    TIMEOUT_MS,
  );
});
