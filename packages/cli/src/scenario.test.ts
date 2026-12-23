import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { sandboxWorks } from "@boros/sandbox-srt";
import { branchesOf, commitAt, fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, RequestSchema, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { settingsFrom } from "./settings.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 30_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

/** Submits the requests, works until idle and answers the overview. */
async function deliver(...requests: ReturnType<typeof requestOf>[]): Promise<string[]> {
  const app = compose(installed);
  try {
    for (const request of requests) await submit(app, installed.project, request);
    await work(app, installed.dataDir);
    return await overview(app);
  } finally {
    await app.store.close();
  }
}

const books = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n" },
);

describe("a scripted request, with real git, a real database and a real gate", () => {
  it(
    "goes from the request to commits on the trunk, one per step",
    async () => {
      const lines = await deliver(books);
      const { repository } = installed.project;

      expect(await subjectsOf(repository, "main")).toEqual([
        "Add the endpoint",
        "Add the book model",
        "Start the project",
      ]);
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
      expect(await fileAt(repository, "main", "endpoint.txt")).toBe("GET /books");
      expect(lines).toEqual([
        expect.stringMatching(/^books {2}merged at [0-9a-f]{10} {2}\(2 sessions, 0 tokens, \$0\.00, \d+s\)$/),
      ]);
      // A stream that is in the trunk keeps nothing on the machine but its record: no folder, no branch.
      expect(existsSync(join(installed.dataDir, "workspaces", "books"))).toBe(false);
      expect(await branchesOf(repository, "boros/*")).toBe("");
    },
    TIMEOUT_MS,
  );

  it(
    "is parked when its gate keeps failing and no new plan of it comes, with the trunk untouched and the evidence kept",
    async () => {
      const trunkBefore = await commitAt(installed.project.repository, "main");
      const broken = requestOf("broken", {
        title: "Write a broken file",
        path: "bad.txt",
        content: "BROKEN",
      });
      const lines = await deliver(broken);

      // By default what is left is planned again, and the runtime of these tests has no new plan to give.
      expect(lines).toEqual([
        expect.stringMatching(
          /^broken {2}parked: attempts_exhausted\. A new plan of what was left was asked for, and none came\. The gate check failed\. {2}\(3 sessions, /,
        ),
      ]);
      expect(await commitAt(installed.project.repository, "main")).toBe(trunkBefore);
      // Two attempts, and the gates were asked twice about each: a refusal counts when it repeats.
      const rounds = readdirSync(join(installed.dataDir, "evidence", "broken"));
      expect(rounds).toHaveLength(4);
      for (const round of rounds) {
        const folder = join(installed.dataDir, "evidence", "broken", round, "1-check");
        expect(JSON.parse(readFileSync(join(folder, "result.json"), "utf8"))).toMatchObject({ exitCode: 1 });
      }
    },
    TIMEOUT_MS,
  );

  it(
    "does nothing when it is run again after it finished",
    async () => {
      await deliver(books);
      const trunk = await commitAt(installed.project.repository, "main");
      expect(await deliver()).toEqual([expect.stringContaining("merged")]);
      expect(await commitAt(installed.project.repository, "main")).toBe(trunk);
    },
    TIMEOUT_MS,
  );
});

describe("two requests at once", () => {
  it(
    "both enter the trunk when they touch different files, the second on top of the first",
    async () => {
      const pricing = requestOf("pricing", { title: "Add a discount", path: "discount.txt", content: "5\n" });
      const lines = await deliver(books, pricing);
      const { repository } = installed.project;

      expect(lines.every((line) => line.includes("merged"))).toBe(true);
      expect((await subjectsOf(repository, "main")).sort()).toEqual(
        ["Add a discount", "Add the book model", "Add the endpoint", "Start the project"].sort(),
      );
      expect(await fileAt(repository, "main", "discount.txt")).toBe("5");
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
    },
    TIMEOUT_MS,
  );

  it(
    "both enter when they change the same lines: the second is put on the first, and settled by its agent",
    async () => {
      const raise = requestOf("raise", { title: "Raise the price", path: "prices.txt", content: "12\n" });
      const lower = requestOf("lower", { title: "Lower the price", path: "prices.txt", content: "8\n" });
      const lines = await deliver(raise, lower);
      const { repository } = installed.project;

      // The two work at once from the same trunk, so either may get there first. The other one finds
      // its work on top of the first, with the line marked, and its agent writes the line again.
      expect(lines.filter((line) => line.includes("merged at"))).toHaveLength(2);
      const [last, before] = await subjectsOf(repository, "main");
      expect([last, before].sort()).toEqual(["Lower the price", "Raise the price"]);
      const settled = last === "Lower the price" ? "8" : "12";
      expect(await fileAt(repository, "main", "prices.txt")).toBe(settled);
      expect(existsSync(join(installed.dataDir, "workspaces", "raise"))).toBe(false);
      expect(existsSync(join(installed.dataDir, "workspaces", "lower"))).toBe(false);
    },
    TIMEOUT_MS,
  );
});

describe("two requests, under a policy that lets two streams work at once", () => {
  it(
    "are both under way at the same time, and both enter the trunk",
    async () => {
      const twoAtOnce = settingsFrom({
        maxConcurrentStreams: 2,
        routes: { implement: { runtime: "scripted" } },
        isolation: { gates: "open" },
      });
      const slow = (stream: string, path: string) =>
        requestOf(stream, { title: `Add ${path}`, path, content: "done\n", waitMs: 400 });
      const app = compose({ ...installed, settings: twoAtOnce });
      try {
        await submit(app, installed.project, slow("one", "one.txt"));
        await submit(app, installed.project, slow("two", "two.txt"));
        await work(app, installed.dataDir);

        const both = await app.store.transaction(async (tx) => [
          ...(await tx.eventsOf(StreamIdSchema.parse("one"))),
          ...(await tx.eventsOf(StreamIdSchema.parse("two"))),
        ]);
        const order = both
          .sort((a, b) => a.meta.occurredAt - b.meta.occurredAt)
          .map((event) => `${event.meta.stream} ${event.body.type}`);
        expect(order.indexOf("two RunStarted")).toBeLessThan(order.indexOf("one RunSucceeded"));
        expect(await overview(app)).toEqual([
          expect.stringContaining("merged"),
          expect.stringContaining("merged"),
        ]);
        expect(await fileAt(installed.project.repository, "main", "one.txt")).toBe("done");
        expect(await fileAt(installed.project.repository, "main", "two.txt")).toBe("done");
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );
});

describe("a request whose runtime cannot take it now", () => {
  it(
    "is left waiting, and delivered when boros waits for the runtime to take work again",
    async () => {
      const later = RequestSchema.parse({
        stream: "later",
        intent: "Sell books in the shop.",
        steps: [
          {
            title: "Add the late file",
            script: {
              actions: [
                { kind: "postpone", ms: 1_200, marker: "come-back.marker" },
                { kind: "write", path: "late.txt", content: "done\n" },
              ],
            },
          },
        ],
      });
      const app = compose(installed);
      try {
        await submit(app, installed.project, later);
        await work(app, installed.dataDir);
        expect(await overview(app)).toEqual([
          expect.stringMatching(
            /^later {2}ready, step 1 of 1, attempt 1, waiting for scripted until \d{4}-\d{2}-\d{2}T.+Z: The script says to come back later\. {2}\(1 session, /,
          ),
        ]);

        await work(app, installed.dataDir, true);
        const { repository } = installed.project;
        expect(await overview(app)).toEqual([
          expect.stringMatching(/^later {2}merged at [0-9a-f]{10} {2}\(2 sessions, /),
        ]);
        expect(await fileAt(repository, "main", "late.txt")).toBe("done");
        await expect(fileAt(repository, "main", "come-back.marker")).rejects.toThrow();
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );
});

describe("a request written for an agent", () => {
  it(
    "is recorded with its words as the instructions of the step",
    async () => {
      const app = compose(installed);
      try {
        const request = RequestSchema.parse({
          stream: "words",
          intent: "Sell books in the shop.",
          steps: [{ title: "Add the model", instructions: "Create the book model and test it." }],
        });
        expect((await submit(app, installed.project, request)).result.kind).toBe("accepted");
        expect(await overview(app)).toEqual(["words  ready, step 1 of 1, attempt 1"]);
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );

  it("is refused when a step has both words and a script, or neither", async () => {
    const step = { title: "Add the model", instructions: "Create it.", script: { actions: [] } };
    expect(RequestSchema.safeParse({ intent: "x", steps: [step] }).success).toBe(false);
    expect(RequestSchema.safeParse({ intent: "x", steps: [{ title: "Add the model" }] }).success).toBe(false);
  });
});

/** The sandbox needs what the system offers for it. Where that is missing, there is nothing to prove here. */
const scratch = mkdtempSync(join(tmpdir(), "boros-probe-"));
const canSandbox = await sandboxWorks(scratch, IsolationSchema.parse({}));
rmSync(scratch, { recursive: true, force: true });

describe.skipIf(!canSandbox)(
  "the gates of a project, held in a sandbox as the policy says by default",
  () => {
    const sandboxed = settingsFrom({ routes: { implement: { runtime: "scripted" } }, replan: { times: 0 } });

    it(
      "pass when the work is good, and cannot write outside the workspace of the stream",
      async () => {
        const escaped = join(installed.folder, "escaped.txt");
        const writeOutside = `require("node:fs").writeFileSync(${JSON.stringify(escaped)}, "x")`;
        const project = ProjectConfigSchema.parse({
          ...installed.project,
          gates: [...installed.project.gates, { name: "escape", command: ["node", "-e", writeOutside] }],
        });
        const app = compose({ ...installed, project, settings: sandboxed });
        try {
          await submit(app, project, books);
          await work(app, installed.dataDir);

          expect(await overview(app)).toEqual([
            expect.stringMatching(/^books {2}parked: attempts_exhausted\. The gate escape failed\./),
          ]);
          expect(existsSync(escaped)).toBe(false);
          const first = readdirSync(join(installed.dataDir, "evidence", "books"))[0] ?? "";
          const passed = join(installed.dataDir, "evidence", "books", first, "1-check", "result.json");
          expect(JSON.parse(readFileSync(passed, "utf8"))).toMatchObject({ exitCode: 0 });
        } finally {
          await app.store.close();
        }
      },
      TIMEOUT_MS,
    );
  },
);
