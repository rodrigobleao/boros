import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type Application, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { CALLS_OF_A_STEP, callsIn, type Death, mortal } from "@boros/application/testing";
import {
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
} from "@boros/issues-github/testing";
import { branchesOf, commitAt, createRemote, fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overview, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { LOCK_FILE } from "./constants.ts";
import { GITHUB_API_VARIABLE } from "./issues.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";
import { seenOf } from "./testing/seen.ts";

/** These tests run real git, a real database, real commands and a server that plays GitHub. */
const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";
const PULLS = `/repos/${REPOSITORY}/pulls`;
const CHECKED = /^\/repos\/acme\/shop\/commits\/([0-9a-f]{40})\/check-runs/;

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
  installed = await installTestProject();
  github = await FakeGitHub.start();
  helper = credentialProgram(join(installed.folder, "credentials"), github.token);
  remote = await createRemote(installed.folder, installed.project.repository);
  // The server that plays GitHub sees the branches of the remote as GitHub sees its own.
  github.pulls.commitAt = (_repository, branch) =>
    ofTheRemote("rev-parse", "--verify", `refs/heads/${branch}`);
  github.pulls.holds = (_repository, base, commit) =>
    ofTheRemote("merge-base", "--is-ancestor", commit, `refs/heads/${base}`) !== undefined;
  process.env[GITHUB_API_VARIABLE] = github.url;
  // Wiring that is wrong fails these tests, and never asks the real GitHub.
  unguard = reachOnly(github.url);
});
afterEach(async () => {
  vi.restoreAllMocks();
  unguard();
  delete process.env[GITHUB_API_VARIABLE];
  await github.close();
  installed.remove();
});

/** The shop, kept at the remote, with what a test says of its checks and of its pull requests. */
function shopWith(more: object): ProjectConfig {
  return ProjectConfigSchema.parse({
    ...installed.project,
    remote: { url: remote, credentials: helper.program },
    ...more,
  });
}

const books = requestOf("books", { title: "Add the book model", path: "model.txt", content: "a book\n" });

/** A boros over the data folder takes the request and works until idle, as `boros run` does. */
async function deliver(project: ProjectConfig): Promise<string[]> {
  const app = compose({ ...installed, project });
  try {
    await submit(app, project, books);
    await work(app, installed.dataDir);
    return await overview(app);
  } finally {
    await app.store.close();
  }
}

const bodyJudgedAt = (commit: string) =>
  [
    "boros takes the stream `books` into the trunk with this change. This is its record: nobody approves it here, and what judged it is said below.",
    "",
    "What was asked:",
    "",
    "    Sell books in the shop.",
    "",
    "The steps:",
    "",
    "1. `Add the book model`",
    "",
    "What judged it:",
    "",
    `- The gates of the project that passed at the commit ${commit}: \`check\`.`,
    "- The checks at its remote: passed.",
    "- Risk tier: T0. `model.txt is T0.`",
    "- Review by another model: none, at this tier.",
    "",
    "What it cost:",
    "",
    "- Sessions of an agent: 1",
    "- Tokens: 0",
  ].join("\n");

describe("a project that asks for a pull request for each stream", () => {
  it(
    "has one opened from the branch that holds the verified commit onto the trunk of the remote, which GitHub then shows as merged",
    async () => {
      // The checks of the remote pass whatever they are asked.
      github.answer = (call) =>
        CHECKED.test(call.path)
          ? {
              status: 200,
              body: { check_runs: [{ id: 1, name: "verify", status: "completed", conclusion: "success" }] },
            }
          : undefined;
      const project = shopWith({
        checks: { repository: REPOSITORY },
        pullRequests: { repository: REPOSITORY },
      });

      expect(await deliver(project)).toEqual([expect.stringMatching(/^books {2}merged at /)]);

      const entered = await commitAt(remote, "main");
      expect(await fileAt(remote, "main", "model.txt")).toBe("a book");
      const [judgedAtForge = ""] = github.calls.flatMap(({ path }) => CHECKED.exec(path)?.[1] ?? []);
      expect(await subjectsOf(installed.project.repository, judgedAtForge)).toEqual([
        "The candidate of boros/books",
        "Start the project",
      ]);
      expect(github.pulls.of(REPOSITORY)).toEqual([
        {
          number: 1,
          title: "Sell books in the shop.",
          body: bodyJudgedAt(judgedAtForge),
          head: "boros/checks/books",
          base: "main",
          sha: entered,
          state: "closed",
          merged: true,
        },
      ]);
      expect(github.asked().filter((asked) => asked.includes("/pulls"))).toEqual([
        `GET ${PULLS}?head=acme%3Aboros%2Fchecks%2Fbooks&state=all&sort=created&direction=desc&per_page=100&page=1`,
        `POST ${PULLS}`,
      ]);
      // The branch that the pull request came from is gone, now that the stream is in.
      expect(await branchesOf(remote, "boros/checks/*")).toBe("");
      // The log holds where the pull request is, as GitHub said it, and the history names it.
      const record = { address: "https://github.com/acme/shop/pull/1", number: 1 };
      const seen = { said: [`change recorded at ${record.address}`], places: { record } };
      expect(await seenOf(installed, project, "books")).toStrictEqual(seen);
    },
    TIMEOUT_MS,
  );

  it(
    "takes the stream into the trunk all the same when the forge refuses the pull request, and says so on the error output",
    async () => {
      const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      github.answer = (call) =>
        call.path === PULLS ? { status: 403, body: { message: "Resource not accessible" } } : undefined;
      const project = shopWith({ pullRequests: { repository: REPOSITORY } });

      expect(await deliver(project)).toEqual([expect.stringMatching(/^books {2}merged at /)]);

      expect(await fileAt(remote, "main", "model.txt")).toBe("a book");
      expect(github.pulls.of(REPOSITORY)).toEqual([]);
      expect(said.mock.calls.map(([line]) => line)).toEqual([
        `boros: The change of the stream books goes on to the trunk, and its record at the forge could not be opened or brought up to date. GitHub answered 403 to POST ${PULLS}: Resource not accessible\n`,
      ]);
      expect(await branchesOf(remote, "boros/checks/*")).toBe("");
      expect(await seenOf(installed, project, "books")).toStrictEqual({ said: [], places: {} });
    },
    TIMEOUT_MS,
  );

  it(
    "links the pull request of a stream that an issue opened to that issue, and still says the end there and closes it",
    async () => {
      // What the scripted runtime plans: a request that is already a plan, whose one step writes a file.
      const instructions = JSON.stringify({
        actions: [{ kind: "write", path: "model.txt", content: "a book\n" }],
      });
      const title = JSON.stringify({ steps: [{ title: "Add model.txt", instructions }], assumptions: [] });
      const asked = github.open(REPOSITORY, { title });
      const project = shopWith({
        issues: { repository: REPOSITORY, label: "boros", authors: ["ana"] },
        pullRequests: { repository: REPOSITORY },
      });
      const app = compose({ ...installed, project });
      try {
        await work(app, installed.dataDir);
        expect(await overview(app)).toEqual([expect.stringMatching(/^issue-1 {2}merged at /)]);
      } finally {
        await app.store.close();
      }

      const [pull] = github.pulls.of(REPOSITORY);
      expect(pull).toMatchObject({ number: 2, head: "boros/checks/issue-1", state: "closed", merged: true });
      expect(pull?.body).toMatch(/\n- Tokens: 0\n\nCloses #1$/);
      expect(asked.comments).toEqual([
        expect.stringContaining("boros took this issue as the stream `issue-1`."),
        expect.stringContaining("The work of the stream `issue-1` is in the trunk"),
      ]);
      expect(asked).toMatchObject({ state: "closed", stateReason: "completed" });
      // The stream says where both are, each as GitHub named its page.
      expect((await seenOf(installed, project, "issue-1")).places).toStrictEqual({
        record: { address: "https://github.com/acme/shop/pull/2", number: 2 },
        askedIn: { address: "https://github.com/acme/shop/issues/1", number: 1 },
      });
    },
    TIMEOUT_MS,
  );

  it(
    "is never asked for one by a project that does not name the key",
    async () => {
      expect(await deliver(shopWith({}))).toEqual([expect.stringMatching(/^books {2}merged at /)]);

      expect(await fileAt(remote, "main", "model.txt")).toBe("a book");
      expect(github.calls).toEqual([]);
      expect(github.pulls.of(REPOSITORY)).toEqual([]);
    },
    TIMEOUT_MS,
  );
});

const OFFER = CALLS_OF_A_STEP + 1;
const TRUNK = OFFER + 2;
const CALLS = TRUNK + 1;

/** Dying before and after the offer, the pull request and the trunk. */
const AROUND_THE_RECORD: Death[] = [OFFER, OFFER + 1, TRUNK].flatMap((atCall) => [
  { atCall, moment: "before" as const },
  { atCall, moment: "after" as const },
]);

describe("with real git and a server that plays GitHub, the process dying around the pull request", () => {
  async function submitAndWork(app: Application, project: ProjectConfig): Promise<void> {
    await submit(app, project, books);
    await work(app, installed.dataDir);
  }

  it(
    "dies at every call that the work makes: none is left out",
    async () => {
      const project = shopWith({ pullRequests: { repository: REPOSITORY } });
      const first = compose({ ...installed, project });
      try {
        expect(await callsIn(first, (app) => submitAndWork(app, project))).toBe(CALLS);
      } finally {
        await first.store.close();
      }
    },
    TIMEOUT_MS,
  );

  it.each(AROUND_THE_RECORD)(
    "at call $atCall, $moment it took effect: a new process takes the stream in once, with one pull request of the commit that entered",
    async (death) => {
      const project = shopWith({ pullRequests: { repository: REPOSITORY } });
      const first = compose({ ...installed, project });
      const doomed = mortal(first, death);
      await Promise.race([submitAndWork(doomed.app, project).catch(() => {}), doomed.died]);
      await doomed.atRest();
      await first.store.close();
      // The dead process never released its lock, and its process id is ours.
      rmSync(join(installed.dataDir, LOCK_FILE), { force: true });

      const survivor = compose({ ...installed, project });
      try {
        await work(survivor, installed.dataDir);
        expect(await overview(survivor)).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      } finally {
        await survivor.store.close();
      }

      const entered = await commitAt(remote, "main");
      expect(github.pulls.of(REPOSITORY)).toMatchObject([
        { number: 1, head: "boros/checks/books", base: "main", sha: entered, state: "closed", merged: true },
      ]);
      expect(await branchesOf(remote, "boros/checks/*")).toBe("");
      // Told once or twice, where the pull request is seen is in the log once.
      const { said } = await seenOf(installed, project, "books");
      expect(said).toEqual(["change recorded at https://github.com/acme/shop/pull/1"]);
    },
    TIMEOUT_MS,
  );
});
