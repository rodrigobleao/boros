import { ProjectConfigSchema } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, report, reportLines, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 30_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

const books = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n" },
);

describe("the report of a project, with real git and a real database", () => {
  it(
    "says how its work went, also for a project with a cap that its work never reached",
    async () => {
      // The scripted runtime costs nothing, so the cap is never reached and the overview says nothing of it.
      const project = ProjectConfigSchema.parse({ ...installed.project, weeklyBudgetUsd: 5 });
      const app = compose({ ...installed, project });
      try {
        await submit(app, project, books);
        await work(app, installed.dataDir);
        expect(await overview(app)).toEqual([expect.stringMatching(/^books {2}merged at /)]);
        expect(reportLines(await report(app, project))).toEqual([
          "streams   1: 1 merged, 0 under way, 0 parked",
          expect.stringMatching(/^median {4}2 sessions, 0 tokens, \$0\.00, \d+s to the trunk$/),
          "reviews   0 changes read, 0 approved at the first reading",
          "steps     2 committed, 2 at their first run",
          "rescues   0 streams handed to the rescue, 0 of them merged",
          "plans     0 streams planned by boros, 0 plannings that gave no plan",
          "spent     0 tokens, $0.00",
        ]);
        expect((await report(app, project, 7)).streams).toBe(1);
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );
});
