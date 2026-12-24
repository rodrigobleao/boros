import { join } from "node:path";
import { type Application, type ProjectConfig, ProjectConfigSchema, summaryOver } from "@boros/application";
import { GitHubChecks } from "@boros/issues-github";
import {
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
} from "@boros/issues-github/testing";
import { createRemote } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { GITHUB_API_VARIABLE } from "./issues.ts";
import { summaryLines } from "./summary.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database, real commands and a server that plays GitHub. */
const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";
const CHECKED = /^\/repos\/acme\/shop\/commits\/([0-9a-f]{40})\/check-runs/;
const ENTRY = /^ {2}books \(Sell books in the shop\.\) {2}commit [0-9a-f]{10}, /;

let installed: TestInstallation;
let github: FakeGitHub;
let helper: CredentialProgram;
let project: ProjectConfig;
let unguard: () => void;
/** The commits whose checks GitHub was asked for, in order: the work of the stream first, then the trunk. */
let judged: string[];
/**
 * How the check of each commit ends, by how many were asked for before it, the last for every one
 * after; `none` is a commit that no check was started for.
 */
let conclusions: string[];

beforeEach(async () => {
  installed = await installTestProject();
  github = await FakeGitHub.start();
  helper = credentialProgram(join(installed.folder, "credentials"), github.token);
  const remote = await createRemote(installed.folder, installed.project.repository);
  judged = [];
  github.answer = (call) => {
    const [, commit] = CHECKED.exec(call.path) ?? [];
    if (commit === undefined) return undefined;
    const conclusion = conclusions[Math.min(judged.length, conclusions.length - 1)] ?? "success";
    judged.push(commit);
    const run = { id: judged.length, name: "verify", status: "completed", conclusion };
    return { status: 200, body: { check_runs: conclusion === "none" ? [] : [run] } };
  };
  project = ProjectConfigSchema.parse({
    ...installed.project,
    remote: { url: remote, credentials: helper.program },
    checks: { repository: REPOSITORY },
  });
  process.env[GITHUB_API_VARIABLE] = github.url;
  // Wiring that is wrong fails these tests, and never asks the real GitHub.
  unguard = reachOnly(github.url);
});
afterEach(async () => {
  unguard();
  delete process.env[GITHUB_API_VARIABLE];
  await github.close();
  installed.remove();
});

const books = requestOf("books", { title: "Add the book model", path: "model.txt", content: "a book\n" });

/**
 * Checks whose clock is moved by their own pauses: a commit that no check was started for is told
 * after minutes of waiting, which pass here at once.
 */
function checksWithoutWaiting(): GitHubChecks {
  let clock = 0;
  const pause = async (ms: number) => {
    clock += ms;
  };
  return new GitHubChecks({ api: github.url, now: () => clock, pause });
}

/** A boros over the data folder takes the request and works until idle, as `boros run` does, and then sums up the day. */
async function summed(wire: (app: Application) => Application = (app) => app): Promise<string[]> {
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
      conclusions = ["success", "failure"];

      expect(await summed()).toEqual([expect.stringMatching(/, trunk red after it, gate verify$/)]);
      // The work of the stream, and the trunk after it twice: one refusal is not enough to call it red.
      expect(judged).toHaveLength(3);
    },
    TIMEOUT_MS,
  );

  it(
    "shows an entry that the trunk was green after, when its checks refused it once and then passed it",
    async () => {
      conclusions = ["success", "failure", "success"];

      expect(await summed()).toEqual([expect.stringMatching(/, trunk green after it$/)]);
      expect(judged).toHaveLength(3);
    },
    TIMEOUT_MS,
  );

  it(
    "shows an entry whose trunk was not read, neither green nor red, when no check was started on it",
    async () => {
      conclusions = ["success", "none"];

      const lines = await summed((app) => ({ ...app, checks: checksWithoutWaiting() }));
      expect(lines).toEqual([expect.stringMatching(/, trunk not read after it$/)]);
      expect(judged.length).toBeGreaterThan(1);
    },
    TIMEOUT_MS,
  );
});
