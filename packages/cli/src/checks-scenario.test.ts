import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, streamOf } from "@boros/application";
import {
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
} from "@boros/issues-github/testing";
import { StreamIdSchema } from "@boros/kernel";
import { branchesOf, commitAt, createRemote, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, type Request, RequestSchema, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { GITHUB_API_VARIABLE } from "./issues.ts";
import { answerChecksOfCommitsHeldAt } from "./testing/forge-checks.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database, real commands and a server that plays GitHub. */
const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";

let installed: TestInstallation;
let github: FakeGitHub;
let helper: CredentialProgram;
let remote: string;
let project: ProjectConfig;
let unguard: () => void;
/** The commits that GitHub ran its check on, in order: each once, when the remote holds it. */
let judged: string[];
/** How the check of each commit ends, by how many commits had theirs before it. */
let conclusions: string[];

beforeEach(async () => {
  installed = await installTestProject();
  github = await FakeGitHub.start();
  helper = credentialProgram(join(installed.folder, "credentials"), github.token);
  remote = await createRemote(installed.folder, installed.project.repository);
  judged = [];
  conclusions = ["success"];
  github.answer = answerChecksOfCommitsHeldAt(remote, (commit) => {
    const conclusion = conclusions[Math.min(judged.length, conclusions.length - 1)] ?? "success";
    judged.push(commit);
    return conclusion;
  });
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

const booksAddedByEachRun = RequestSchema.parse({
  stream: "books",
  intent: "Sell books in the shop.",
  steps: [
    {
      title: "Add the book model",
      script: { actions: [{ kind: "append", path: "model.txt", content: "a book\n" }] },
    },
  ],
});

/** A boros over the data folder takes the request and works until idle, as `boros run` does. */
async function deliver(request: Request): Promise<{ lines: string[]; kinds: string[] }> {
  const app = compose({ ...installed, project });
  try {
    await submit(app, project, request);
    await work(app, installed.dataDir);
    const events = (await streamOf(app, project, StreamIdSchema.parse("books")))?.history ?? [];
    return { lines: await overview(app), kinds: events.map((event) => event.body.type) };
  } finally {
    await app.store.close();
  }
}

describe("a project whose checks run at its remote", () => {
  it(
    "has the work of a stream judged there, on the commit that boros took to a branch of its own",
    async () => {
      const { lines } = await deliver(books);

      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      expect(judged).toHaveLength(1);
      const askedOfJudged = `GET /repos/${REPOSITORY}/commits/${judged[0]}/check-runs?per_page=100&filter=all`;
      const [askedBeforeItWasOffered, askedOnceOffered, ...askedMore] = github.asked();
      expect(askedBeforeItWasOffered).toBe(askedOfJudged);
      expect(askedOnceOffered).toBe(askedOfJudged);
      expect(askedMore).toEqual([]);
      // The remote held what was judged, on a branch of boros that is gone now that the stream is in.
      expect(await fileAt(remote, judged[0] ?? "", "model.txt")).toBe("a book");
      expect(await branchesOf(remote, "boros/checks/*")).toBe("");
      expect(await commitAt(remote, "main")).toBe(await commitAt(installed.project.repository, "main"));
      expect(await fileAt(remote, "main", "model.txt")).toBe("a book");
      expect(helper.times()).toBeGreaterThan(0);
    },
    TIMEOUT_MS,
  );

  it(
    "sends the work back to its agent when a check there refuses it, and takes it in when the check passes",
    async () => {
      conclusions = ["failure", "success"];
      const { lines, kinds } = await deliver(booksAddedByEachRun);

      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      const runsAndGates = kinds.filter((kind) => kind === "RunStarted" || kind.startsWith("Gates"));
      expect(runsAndGates).toEqual([
        "RunStarted",
        "GatesAskedAgain",
        "GatesFailed",
        "RunStarted",
        "GatesPassed",
      ]);
      const [refused = "", passed = "", ...others] = judged;
      expect(others).toEqual([]);
      expect(await fileAt(remote, refused, "model.txt")).toBe("a book");
      expect(await fileAt(remote, passed, "model.txt")).toBe("a book\na book");
      expect(await fileAt(remote, "main", "model.txt")).toBe("a book\na book");
    },
    TIMEOUT_MS,
  );
});
