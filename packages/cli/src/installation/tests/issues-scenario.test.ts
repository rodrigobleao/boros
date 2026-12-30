import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AccessFileSchema } from "@boros/api";
import { NoticeSchema, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { mortal } from "@boros/application/testing";
import {
  type CredentialProgram,
  credentialProgram,
  FakeGitHub,
  reachOnly,
} from "@boros/issues-github/testing";
import { StreamIdSchema } from "@boros/kernel";
import { commitAt, createRemote, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overview, submit, tell, work } from "../../commands/commands.ts";
import { compose } from "../../commands/compose.ts";
import { serve } from "../../service/serve.ts";
import { DERIVED_ID_CHARS } from "../../shared/ids.ts";
import { Readings } from "../../shared/readings.ts";
import { installTestProject, requestOf, type TestInstallation } from "../../testing/installation.ts";
import { afterAPaceOf } from "../../testing/witness.ts";
import { GITHUB_API_VARIABLE } from "../issues.ts";

/** These tests run real git, a real database, real commands and a server that plays GitHub. */
const TIMEOUT_MS = 60_000;

const REPOSITORY = "acme/shop";

/** How often a test looks at what the server holds while boros works, and how many times at most. */
const LOOK_MS = 50;
const LOOKS = 1_000;

/** A boros that serves carries out two requests, one after the other, each with time to spare. */
const SERVING_TIMEOUT_MS = 150_000;

let installed: TestInstallation;
let github: FakeGitHub;
let helper: CredentialProgram;
let remote: string;
let project: ProjectConfig;
let receiver: Server;
let received: string[];
let unguard: () => void;

beforeEach(async () => {
  installed = await installTestProject();
  github = await FakeGitHub.start();
  helper = credentialProgram(join(installed.folder, "credentials"), github.token);
  remote = await createRemote(installed.folder, installed.project.repository);
  received = [];
  receiver = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const address = receiver.address();
  if (address === null || typeof address === "string") throw new Error("The receiver has no port.");
  const notices = `http://127.0.0.1:${address.port}/boros`;
  project = ProjectConfigSchema.parse({
    ...installed.project,
    remote: { url: remote, credentials: helper.program },
    issues: { repository: REPOSITORY, label: "boros", authors: ["ana"] },
    notices: { url: notices },
  });
  process.env[GITHUB_API_VARIABLE] = github.url;
  // Wiring that is wrong fails these tests, and never asks the real GitHub.
  unguard = reachOnly(github.url, notices);
});
afterEach(async () => {
  vi.restoreAllMocks();
  unguard();
  delete process.env[GITHUB_API_VARIABLE];
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
  await github.close();
  installed.remove();
});

/** What the scripted runtime plans: a request that is already a plan, whose one step writes a file. */
function writing(path: string, content: string): string {
  const instructions = JSON.stringify({ actions: [{ kind: "write", path, content }] });
  return JSON.stringify({ steps: [{ title: `Add ${path}`, instructions }], assumptions: [] });
}

const taken = (stream: string) =>
  [
    `boros took this issue as the stream \`${stream}\`. It read the title, the text, the labels and the comments of whoever may ask for work, as they were then, and reads nothing that is written here later. How the work ends is said here.`,
    "",
    "<!-- boros:taken -->",
  ].join("\n");

/** A new boros over the same data folder works until idle, as `boros run` does. Answers the overview. */
async function run(): Promise<string[]> {
  const app = compose({ ...installed, project });
  try {
    await work(app, installed.dataDir);
    return await overview(app);
  } finally {
    await app.store.close();
  }
}

async function until(holds: () => boolean): Promise<void> {
  for (let look = 0; look < LOOKS && !holds(); look++) await sleep(LOOK_MS);
  if (!holds()) throw new Error("What the test waited for did not happen.");
}

describe("a project whose work is asked in the issues of its repository", () => {
  it(
    "takes the issue of someone who may ask, carries it out into the trunk, says so there and closes it",
    async () => {
      const asked = github.open(REPOSITORY, { title: writing("model.txt", "a book\n") });
      const other = github.open(REPOSITORY, { title: writing("other.txt", "x\n"), user: "mallory" });
      const lines = await run();

      expect(lines).toEqual([expect.stringMatching(/^issue-1 {2}merged at [0-9a-f]{10} {2}\(2 sessions, /)]);
      const commit = await commitAt(remote, "main");
      expect(await fileAt(remote, "main", "model.txt")).toBe("a book");
      expect(asked.comments).toEqual([
        taken("issue-1"),
        expect.stringMatching(
          new RegExp(
            `^The work of the stream \`issue-1\` is in the trunk, as the commit ${commit}\\.\n\n<!-- boros:merged [0-9a-f]{${DERIVED_ID_CHARS}} -->$`,
          ),
        ),
      ]);
      expect(asked).toMatchObject({ state: "closed", stateReason: "completed" });
      expect(other).toMatchObject({ state: "open", comments: [] });

      // The receiver of notices that the project also names was told of the same end.
      expect(received.map((body) => NoticeSchema.parse(JSON.parse(body)))).toMatchObject([
        { stream: "issue-1", ending: "merged", commit, openedBy: "issue-1-d21b2cdf12b74c75" },
      ]);
    },
    TIMEOUT_MS,
  );

  it(
    "records who asked, and takes the issue once however many times boros runs",
    async () => {
      const asked = github.open(REPOSITORY, { title: writing("model.txt", "a book\n") });
      await run();
      const written = [...asked.comments];
      // Someone opens the issue again: it was taken, and is not taken again.
      asked.state = "open";
      const lines = await run();

      expect(lines).toHaveLength(1);
      expect(asked.comments).toEqual(written);
      expect(asked.state).toBe("open");
      const app = compose({ ...installed, project });
      try {
        const history = await app.store.transaction((tx) => tx.eventsOf(StreamIdSchema.parse("issue-1")));
        expect(history[0]).toMatchObject({
          meta: { actor: { kind: "person", id: "ana" }, causedBy: "issue-1-d21b2cdf12b74c75" },
          body: { type: "StreamOpened", intent: writing("model.txt", "a book\n") },
        });
        expect(history.filter((event) => event.body.type === "StreamOpened")).toHaveLength(1);
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "says in the issue why the stream is parked, leaves it open, and says each end of a stream taken up again",
    async () => {
      const asked = github.open(REPOSITORY, { title: "Sell books", body: "A model for a book." });
      const lines = await run();

      expect(lines).toEqual([expect.stringMatching(/^issue-1 {2}parked: planning_failed\. /)]);
      const parked = new RegExp(
        [
          "^The stream `issue-1` stopped before the trunk, and is parked: `planning_failed`\\.",
          "",
          "Why: the work could not be planned\\.",
          "",
          "This issue stays open\\. `boros resume issue-1` takes the stream up again\\.",
          "",
          `<!-- boros:parked [0-9a-f]{${DERIVED_ID_CHARS}} -->$`,
        ].join("\n"),
      );
      expect(asked.comments).toEqual([taken("issue-1"), expect.stringMatching(parked)]);
      expect(asked.state).toBe("open");

      const app = compose({ ...installed, project });
      try {
        await tell(app, project, StreamIdSchema.parse("issue-1"), { type: "ResumeStream" });
        await work(app, installed.dataDir);
      } finally {
        await app.store.close();
      }
      expect(asked.comments).toEqual([
        taken("issue-1"),
        expect.stringMatching(parked),
        expect.stringMatching(parked),
      ]);
      expect(asked.comments[2]).not.toBe(asked.comments[1]);
    },
    TIMEOUT_MS,
  );

  it(
    "goes on with its other work when the issues cannot be read, and says so on the error output",
    async () => {
      const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      github.open(REPOSITORY, { title: writing("model.txt", "a book\n") });
      github.token = "another-secret";
      const app = compose({ ...installed, project });
      try {
        const byHand = requestOf("books", { title: "Add the page", path: "page.txt", content: "a page\n" });
        await submit(app, project, byHand);
        await work(app, installed.dataDir);
        expect(await overview(app)).toEqual([expect.stringMatching(/^books {2}merged at /)]);
      } finally {
        await app.store.close();
      }

      expect(said.mock.calls.map(([line]) => line)).toEqual([
        `boros: In the project shop: What is asked of the project could not be read. GitHub answered 401 to GET /repos/${REPOSITORY}/issues?state=open&labels=boros&sort=created&direction=desc&per_page=100&page=1: Bad credentials\n`,
      ]);
      expect(await fileAt(remote, "main", "page.txt")).toBe("a page");
    },
    TIMEOUT_MS,
  );
});

const CALL_THAT_WRITES_COMMENT_AFTER_READING_THEM = 2;

describe("with a real database and the issues of a server, the process dying as it says that it took an issue", () => {
  it.each([
    { atCall: CALL_THAT_WRITES_COMMENT_AFTER_READING_THEM, moment: "before" as const },
    { atCall: CALL_THAT_WRITES_COMMENT_AFTER_READING_THEM, moment: "after" as const },
  ])(
    "$moment the comment was written: a new process takes the issue once, and the issue is told so once",
    async (death) => {
      const asked = github.open(REPOSITORY, { title: writing("model.txt", "a book\n") });
      const first = compose({ ...installed, project });
      const dying = mortal(first, death);
      await Promise.race([new Readings(dying.app).read(), dying.died]);
      await dying.atRest();
      await first.store.close();
      expect(asked.comments).toEqual(death.moment === "after" ? [taken("issue-1")] : []);

      const lines = await run();
      expect(lines).toEqual([expect.stringMatching(/^issue-1 {2}merged at /)]);
      expect(asked.comments).toHaveLength(2);
      expect(asked.comments[0]).toBe(taken("issue-1"));
      expect(asked.state).toBe("closed");
    },
    TIMEOUT_MS,
  );
});

describe("a boros that serves, for a project whose work is asked in issues", () => {
  it(
    "reads the issues when it starts and at its pace after that, works on what it took, and stops reading when it ends",
    async () => {
      const first = github.open(REPOSITORY, { title: writing("model.txt", "a book\n") });
      const app = compose({ ...installed, project });
      const serving = await serve(app, installed.dataDir, AccessFileSchema.parse({}), "127.0.0.1:0", LOOK_MS);
      try {
        await until(() => first.state === "closed");
        const second = github.open(REPOSITORY, { title: writing("page.txt", "a page\n") });
        await until(() => second.state === "closed");
        expect(second.comments[0]).toBe(taken("issue-2"));
        expect(await fileAt(remote, "main", "page.txt")).toBe("a page");
      } finally {
        await serving.close();
      }
      // Closing ended the reading under way: a reading after this one would be a pace that it left.
      const readings = () =>
        github.calls.filter(({ method, path }) => method === "GET" && path.includes("/issues?")).length;
      const read = readings();
      const late = github.open(REPOSITORY, { title: writing("late.txt", "late\n") });
      await afterAPaceOf(LOOK_MS, until);

      expect(readings()).toBe(read);
      expect(late.comments).toEqual([]);
      await app.store.close();
    },
    SERVING_TIMEOUT_MS,
  );
});
