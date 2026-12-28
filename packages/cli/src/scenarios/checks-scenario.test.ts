import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, streamOf } from "@boros/application";
import {
  answerChecksOf,
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
} from "@boros/issues-github/testing";
import { StreamIdSchema } from "@boros/kernel";
import { branchesOf, commitAt, createRemote, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { GITHUB_API_VARIABLE } from "../installation/issues.ts";
import {
  installTestProject,
  requestOf,
  scenarioSettings,
  type TestInstallation,
} from "../testing/installation.ts";

/** These tests run real git, a real database, real commands and a server that plays GitHub. */
const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";

let installed: TestInstallation;
let github: FakeGitHub;
let helper: CredentialProgram;
let remote: string;
let project: ProjectConfig;
let unguard: () => void;
/** The commits whose checks GitHub was asked for, in order. */
let judged: string[];
/** How the check of each commit ends, by how many were asked for before it. */
let conclusions: string[];

beforeEach(async () => {
  installed = await installTestProject();
  github = await FakeGitHub.start();
  helper = credentialProgram(join(installed.folder, "credentials"), github.token);
  remote = await createRemote(installed.folder, installed.project.repository);
  judged = [];
  conclusions = ["success"];
  github.answer = answerChecksOf(REPOSITORY, (commit) => {
    const conclusion = conclusions[Math.min(judged.length, conclusions.length - 1)] ?? "success";
    judged.push(commit);
    return [{ id: judged.length, name: "verify", conclusion }];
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

const threeStepsToReview = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the price of a book", path: "price.txt", content: "12\n" },
  { title: "Add the manifest", path: "package.json", content: '{ "name": "shop" }\n' },
);
const readByAReviewer = scenarioSettings({
  routes: { implement: { runtime: "scripted" }, review: { runtime: "scripted" } },
  isolation: { gates: "open" },
  effectTries: { firstPauseSeconds: 0 },
});

/** A boros over the data folder takes the request and works until idle, as `boros run` does. */
async function deliver(
  request = books,
  settings = installed.settings,
): Promise<{ lines: string[]; kinds: string[] }> {
  const app = compose({ ...installed, settings, project });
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
      const { lines, kinds } = await deliver();

      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      expect(judged).toHaveLength(2);
      expect(judged[1]).toBe(await commitAt(remote, "main"));
      expect(kinds.at(-1)).toBe("TrunkPassed");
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
    "has the three steps of a stream judged there once, as the commit of the third seal, before its review",
    async () => {
      const { lines, kinds } = await deliver(threeStepsToReview, readByAReviewer);

      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      const step = ["RunStarted", "RunSucceeded", "GatesPassed", "StepSealed"];
      expect(kinds).toEqual([
        "StreamPlanned",
        ...step,
        ...step,
        ...step,
        "ChecksAwaited",
        "GatesPassed",
        "ChangeAssessed",
        "ReviewPassed",
        "StreamMerged",
        "TrunkPassed",
      ]);
      const [ofTheWholeChange, ...ofTheTrunkAfterTheEntry] = judged;
      expect(ofTheWholeChange).toBe(await commitAt(remote, "main"));
      expect(ofTheTrunkAfterTheEntry).toEqual([ofTheWholeChange]);
      expect(await fileAt(remote, "main", "model.txt")).toBe("a book");
      expect(await fileAt(remote, "main", "package.json")).toBe('{ "name": "shop" }');
    },
    TIMEOUT_MS,
  );

  it.each([
    { how: "does not list the check static", ofStatic: [] },
    { how: "lists the check static as skipped", ofStatic: [{ name: "static", conclusion: "skipped" }] },
  ])(
    "takes a change into the trunk, asking once and refusing nothing, when the forge $how",
    async ({ ofStatic }) => {
      github.answer = answerChecksOf(REPOSITORY, (commit) => {
        judged.push(commit);
        return [{ name: "verify", conclusion: "success" }, ...ofStatic];
      });
      project = ProjectConfigSchema.parse({
        ...project,
        checks: { repository: REPOSITORY, certain: ["verify"] },
      });
      const { lines, kinds } = await deliver();

      expect(project.gates.map((gate) => gate.name)).toEqual(["check"]);
      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      expect(kinds).toEqual([
        "StreamPlanned",
        "RunStarted",
        "RunSucceeded",
        "GatesPassed",
        "StepSealed",
        "ChecksAwaited",
        "GatesPassed",
        "ChangeAssessed",
        "StreamMerged",
        "TrunkPassed",
      ]);
      const entered = await commitAt(remote, "main");
      expect(judged).toEqual([entered, entered]);
    },
    TIMEOUT_MS,
  );

  it(
    "sends the work back to its agent when a check there refuses it, and takes it in when the check passes",
    async () => {
      conclusions = ["failure", "success"];
      const { lines, kinds } = await deliver();

      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      expect(
        kinds.filter((kind) => kind === "GatesFailed" || kind === "GatesAskedAgain").length,
      ).toBeGreaterThan(0);
      expect(judged.length).toBeGreaterThanOrEqual(2);
    },
    TIMEOUT_MS,
  );
});
