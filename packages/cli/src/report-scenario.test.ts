import { ProjectConfigSchema, reportOf } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, report, reportLines, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { summary, summaryLines } from "./summary.ts";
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
          "gates     0 refusals asked again, 0 of them did not repeat",
          "spent     0 tokens, $0.00",
        ]);
        expect((await report(app, project, 7)).streams).toBe(1);
        const summarized = await summary(app, project, 1);
        expect(summarized.merged).toEqual([expect.objectContaining({ stream: "books" })]);
        const [merged] = summarized.merged;
        expect(summaryLines(summarized)).toContain(
          `  books (Sell books in the shop.)  commit ${merged?.commit.slice(0, 10)}`,
        );
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );
});

describe("the report of a project, as a person reads it", () => {
  it("says how many refusals of the gates were asked again, and how many of those did not repeat", () => {
    const lines = reportLines({ ...reportOf([]), gatesAskedAgain: 3, gateRefusalsNotRepeated: 2 });
    expect(lines).toContain("gates     3 refusals asked again, 2 of them did not repeat");
  });
});
