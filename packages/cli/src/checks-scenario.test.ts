import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import {
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
} from "@boros/issues-github/testing";
import { StreamIdSchema } from "@boros/kernel";
import { commitAt, createRemote, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { eventsOfStream } from "./history.ts";
import { GITHUB_API_VARIABLE } from "./issues.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database, real commands and a server that plays GitHub. */
const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";
const CHECKED = /^\/repos\/acme\/shop\/commits\/([0-9a-f]{40})\/check-runs/;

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
  github.answer = (call) => {
    const [, commit] = CHECKED.exec(call.path) ?? [];
    if (commit === undefined) return undefined;
    const conclusion = conclusions[Math.min(judged.length, conclusions.length - 1)] ?? "success";
    judged.push(commit);
    return {
      status: 200,
      body: { check_runs: [{ id: judged.length, name: "verify", status: "completed", conclusion }] },
    };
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

/** A boros over the data folder takes the request and works until idle, as `boros run` does. */
async function deliver(): Promise<{ lines: string[]; kinds: string[] }> {
  const app = compose({ ...installed, project });
  try {
    await submit(app, project, books);
    await work(app, installed.dataDir);
    const events = (await eventsOfStream(app, project, StreamIdSchema.parse("books"))) ?? [];
    return { lines: await overview(app), kinds: events.map((event) => event.body.type) };
  } finally {
    await app.store.close();
  }
}

describe("a project whose checks run at its remote", () => {
  it(
    "has the work of a stream judged there, on the commit that boros took to a branch of its own",
    async () => {
      const { lines } = await deliver();

      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      expect(judged).toHaveLength(1);
      const offered = await commitAt(remote, "refs/heads/boros/checks/books");
      expect(judged[0]).toBe(offered);
      expect(await fileAt(remote, offered, "model.txt")).toBe("a book");
      expect(await fileAt(remote, "main", "model.txt")).toBe("a book");
      expect(helper.times()).toBeGreaterThan(0);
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
