import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { overview, RequestSchema, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { RUNS_FOLDER } from "../constants.ts";
import { installTestProject, scenarioSettings, type TestInstallation } from "../testing/installation.ts";

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

const settings = scenarioSettings({
  routes: { implement: { runtime: "scripted" }, review: { runtime: "scripted" } },
  review: { fromTier: "T1" },
  isolation: { gates: "open" },
});

const script = {
  actions: [
    { kind: "write", path: "packages/api/src/books.ts", content: "export const books = [];\n" },
    { kind: "write", path: "packages/kernel/src/x.ts", content: "export const x = 1;\n" },
    { kind: "write", path: "docs/books.md", content: "The shop sells books.\n" },
  ],
};
const step = { title: "Add the endpoint of books", script };

const STEP_AS_REVIEWED = `1. ${step.title}\n${JSON.stringify(script)}\n`;

const EVENTS_OF_REVIEWED_STREAM = [
  "StreamPlanned",
  "RunStarted",
  "RunSucceeded",
  "GatesPassed",
  "StepSealed",
  "ChangeAssessed",
  "ReviewPassed",
  "StreamMerged",
];

const AskedSchema = z.object({ purpose: z.string(), instructions: z.string() });

function briefsOfReviewers(stream: string): string[] {
  const runs = join(installed.dataDir, RUNS_FOLDER, stream);
  return readdirSync(runs)
    .map((run) => AskedSchema.parse(JSON.parse(readFileSync(join(runs, run, "request.json"), "utf8"))))
    .filter((asked) => asked.purpose === "review")
    .map((asked) => asked.instructions);
}

async function deliverStep(stream: string, asked: object) {
  const app = compose({ ...installed, settings });
  try {
    const request = RequestSchema.parse({ stream, intent: "Sell books in the shop.", steps: [asked] });
    const submitted = await submit(app, installed.project, request);
    await work(app, installed.dataDir);
    const history = await app.store.transaction((tx) => tx.eventsOf(submitted.stream));
    const events = history.map((event) => event.body);
    return {
      lines: await overview(app),
      types: events.map((event) => event.type),
      sealed: events.filter((event) => event.type === "StepSealed"),
    };
  } finally {
    await app.store.close();
  }
}

describe("a step that changes a file outside the paths it names, with real git and a real database", () => {
  it("is read with that file listed under it, and no document, and enters the trunk all the same", async () => {
    const { lines, types, sealed } = await deliverStep("named", { ...step, paths: ["packages/api/**"] });

    expect(sealed).toEqual([
      {
        type: "StepSealed",
        step: 0,
        commit: expect.stringMatching(/^[0-9a-f]{40}$/),
        outside: { count: 1, paths: ["packages/kernel/src/x.ts"] },
      },
    ]);
    const briefs = briefsOfReviewers("named");
    expect(briefs).toHaveLength(1);
    expect(briefs[0]).toContain(
      `${STEP_AS_REVIEWED}Paths that this step changed and its plan did not expect:\n- packages/kernel/src/x.ts\n\n`,
    );
    expect(types).toEqual(EVENTS_OF_REVIEWED_STREAM);
    expect(lines).toEqual([expect.stringMatching(/^named {2}merged at [0-9a-f]{10} {2}\(2 sessions, /)]);
    const { repository } = installed.project;
    expect(await fileAt(repository, "main", "packages/kernel/src/x.ts")).toBe("export const x = 1;");
    expect(await fileAt(repository, "main", "docs/books.md")).toBe("The shop sells books.");
  });
});

describe("the same step when it names no paths, with real git and a real database", () => {
  it("records the events it always did, and neither its commit nor its reviewer is told of a path outside", async () => {
    const { lines, types, sealed } = await deliverStep("unnamed", step);

    expect(types).toEqual(EVENTS_OF_REVIEWED_STREAM);
    expect(sealed).toHaveLength(1);
    expect(sealed[0]).not.toHaveProperty("outside");
    const briefs = briefsOfReviewers("unnamed");
    expect(briefs).toHaveLength(1);
    expect(briefs[0]).toContain(`${STEP_AS_REVIEWED}\nSee the whole change with: `);
    expect(briefs[0]).not.toContain("did not expect");
    expect(lines).toEqual([expect.stringMatching(/^unnamed {2}merged at [0-9a-f]{10} {2}\(2 sessions, /)]);
  });
});
