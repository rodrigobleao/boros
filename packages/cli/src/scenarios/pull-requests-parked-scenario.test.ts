import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { type Application, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import {
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
} from "@boros/issues-github/testing";
import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { commitAt, createRemote, fileAt, pushedElsewhere } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, tell, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { GITHUB_API_VARIABLE } from "../installation/issues.ts";
import { installTestProject, requestOf, type TestInstallation } from "../testing/installation.ts";

/** These tests run real git, a real database, real commands and a server that plays GitHub. */
const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";
const PULLS = `/repos/${REPOSITORY}/pulls`;
const OF_THE_BRANCH = `GET ${PULLS}?head=acme%3Aboros%2Fchecks%2Fbooks&state=all&sort=created&direction=desc&per_page=100&page=1`;
const CLASHED =
  "boros will not take this change into the trunk: the trunk refused the change because other work changed the same lines first.";

let installed: TestInstallation;
let github: FakeGitHub;
let helper: CredentialProgram;
let remote: string;
let unguard: () => void;

/** What git says of the remote, at once, or nothing when git refuses: the server answers without waiting. */
function ofTheRemote(...args: string[]): string | undefined {
  try {
    return execFileSync("git", ["-C", remote, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  } catch {
    return undefined;
  }
}

beforeEach(async () => {
  const fresh = await installTestProject();
  // One try for each step: a stream that the trunk refuses once is parked there.
  const policy = PolicySchema.parse({ ...fresh.settings.policy, maxAttemptsPerStep: 1 });
  installed = { ...fresh, settings: { ...fresh.settings, policy } };
  github = await FakeGitHub.start();
  helper = credentialProgram(join(installed.folder, "credentials"), github.token);
  remote = await createRemote(installed.folder, installed.project.repository);
  // The server that plays GitHub sees the branches of the remote, and their history, as GitHub sees its own.
  github.pulls.commitAt = (_repository, branch) =>
    ofTheRemote("rev-parse", "--verify", `refs/heads/${branch}`);
  github.pulls.holds = (_repository, base, commit) =>
    ofTheRemote("merge-base", "--is-ancestor", commit, `refs/heads/${base}`) !== undefined;
  github.pulls.follows = (_repository, commit, earlier) =>
    ofTheRemote("merge-base", "--is-ancestor", earlier, commit) !== undefined;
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
 * The same boros, where someone else puts on the trunk of the remote a file of the same name, with
 * other lines, right after the first pull request is opened: the trunk then refuses the stream.
 */
function clashingAfterTheRecord(app: Application): Application {
  const { records } = app;
  let clashed = false;
  return {
    ...app,
    records: {
      async open(project, record) {
        const where = await records.open(project, record);
        if (!clashed) await pushedElsewhere(installed.folder, remote, "model.txt", "a magazine\n");
        clashed = true;
        return where;
      },
      close: (project, head, reason) => records.close(project, head, reason),
    },
  };
}

/**
 * A boros over the data folder, as a test makes it, does what the test says and works until idle,
 * as `boros run` does. The work goes through that same boros, and not only what it was told.
 */
async function working(
  project: ProjectConfig,
  told: (app: Application) => Promise<unknown>,
  made: (app: Application) => Application = (app) => app,
) {
  const composed = compose({ ...installed, project });
  const app = made(composed);
  try {
    await told(app);
    await work(app, installed.dataDir);
    return await overview(app);
  } finally {
    await composed.store.close();
  }
}

describe("the pull request of a stream that the trunk refused", () => {
  it(
    "is closed, not merged, saying why, and when the stream is taken up again and enters, a new one records it",
    async () => {
      const project = ProjectConfigSchema.parse({
        ...installed.project,
        remote: { url: remote, credentials: helper.program },
        pullRequests: { repository: REPOSITORY },
      });

      const parked = await working(project, (app) => submit(app, project, books), clashingAfterTheRecord);
      expect(parked).toEqual([
        expect.stringMatching(
          /^books {2}parked: attempts_exhausted\. The scripted analyst stops a work whose step used every try\. /,
        ),
      ]);
      expect(await fileAt(remote, "main", "model.txt")).toBe("a magazine");
      const [first] = github.pulls.of(REPOSITORY);
      expect(first).toMatchObject({ number: 1, head: "boros/checks/books", state: "closed", merged: false });
      expect(first?.body).toMatch(/\n- Tokens: 0\n\n/);
      expect(first?.body?.endsWith(`\n\n${CLASHED}`)).toBe(true);
      expect(github.asked().filter((asked) => asked.includes("/pulls"))).toEqual([
        OF_THE_BRANCH,
        `POST ${PULLS}`,
        OF_THE_BRANCH,
        `PATCH ${PULLS}/1`,
      ]);
      github.calls.length = 0;

      const stream = StreamIdSchema.parse("books");
      const merged = await working(project, (app) => tell(app, project, stream, { type: "ResumeStream" }));
      expect(merged).toEqual([expect.stringMatching(/^books {2}merged at /)]);

      // The work was put on top of the trunk again, so the branch of the stream was pushed over:
      // GitHub does not open the first one again, which stays closed as it was, and a new one enters.
      const entered = await commitAt(remote, "main");
      expect(await fileAt(remote, "main", "model.txt")).toBe("a book");
      expect(github.pulls.of(REPOSITORY)).toMatchObject([
        { number: 1, sha: first?.sha, body: first?.body, state: "closed", merged: false },
        { number: 2, head: "boros/checks/books", sha: entered, state: "closed", merged: true },
      ]);
      expect(github.asked().filter((asked) => asked.includes("/pulls"))).toEqual([
        OF_THE_BRANCH,
        `PATCH ${PULLS}/1`,
        `POST ${PULLS}`,
      ]);
    },
    TIMEOUT_MS,
  );
});
