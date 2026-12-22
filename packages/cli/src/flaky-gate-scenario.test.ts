import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { overview, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { RUNS_FOLDER } from "./constants.ts";
import { historyLines } from "./history.ts";
import { settingsFrom } from "./settings.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 30_000;

/**
 * A check that does not always give the same answer: it fails the first time it runs, says why, and
 * passes ever after. What it remembers is kept beside it, outside the files that it judges.
 */
const SOMETIMES_SCRIPT = `import { existsSync, writeFileSync } from "node:fs";
const failedBefore = new URL("./failed-before", import.meta.url);
if (existsSync(failedBefore)) process.exit(0);
writeFileSync(failedBefore, "");
console.log("FAIL store.test.ts: the hook timed out in 10000ms");
process.exit(1);
`;

/** Every change is read, by a reviewer that follows a script, so that what it is told can be seen. */
const settings = settingsFrom({
  routes: { implement: { runtime: "scripted" }, review: { runtime: "scripted" } },
  review: { fromTier: "T0" },
  isolation: { gates: "open" },
});

let installed: TestInstallation;
beforeEach(async () => {
  const made = await installTestProject();
  const sometimes = join(made.folder, "sometimes.mjs");
  writeFileSync(sometimes, SOMETIMES_SCRIPT);
  const gates = [...made.project.gates, { name: "sometimes", command: ["node", sometimes] }];
  installed = { ...made, project: ProjectConfigSchema.parse({ ...made.project, gates }) };
});
afterEach(() => installed.remove());

const AskedSchema = z.object({ purpose: z.string(), instructions: z.string() });
const ResultSchema = z.object({ exitCode: z.number() });

/** What each agent that worked for a stream was asked, read from the folders of its runs. */
function askedOf(stream: string) {
  const runs = join(installed.dataDir, RUNS_FOLDER, stream);
  return readdirSync(runs).map((run) =>
    AskedSchema.parse(JSON.parse(readFileSync(join(runs, run, "request.json"), "utf8"))),
  );
}

/** How the gate `sometimes` ended in each round of a stream, the lowest exit code first. */
function endingsOf(stream: string): number[] {
  const rounds = join(installed.dataDir, "evidence", stream);
  return readdirSync(rounds)
    .map((round) => readFileSync(join(rounds, round, "2-sometimes", "result.json"), "utf8"))
    .map((result) => ResultSchema.parse(JSON.parse(result)).exitCode)
    .sort();
}

describe("a request whose project has a check that fails now and then, with real git and real commands", () => {
  it(
    "enters the trunk in one session: the check is asked again, and its refusal is kept and shown",
    async () => {
      const books = requestOf("books", {
        title: "Add the book model",
        path: "model.txt",
        content: "a book\n",
      });
      const app = compose({ ...installed, settings });
      try {
        const { stream } = await submit(app, installed.project, books);
        await work(app, installed.dataDir);
        const history = await app.store.transaction((tx) => tx.eventsOf(stream));

        const types = history.map((event) => event.body.type);
        expect(types.filter((type) => type.startsWith("Gates"))).toEqual(["GatesAskedAgain", "GatesPassed"]);
        expect(types).not.toContain("StepRetryGranted");
        expect(await overview(app)).toEqual([
          // One session wrote the file and one read the change. No other was needed.
          expect.stringMatching(/^books {2}merged at [0-9a-f]{10} {2}\(2 sessions, /),
        ]);

        // Both rounds are there to be looked at: the one that refused, and the one that let the work in.
        expect(endingsOf("books")).toEqual([0, 1]);
        const lines = historyLines(history);
        const askedAt = lines.findIndex((line) =>
          line.endsWith("gates failed (step), gate sometimes, asked again"),
        );
        expect(askedAt).toBeGreaterThanOrEqual(0);
        expect(lines.slice(askedAt + 1, askedAt + 3)).toEqual([
          "  FAIL store.test.ts: the hook timed out in 10000ms",
          "  exit code 1",
        ]);

        const asked = askedOf("books");
        expect(asked.filter(({ purpose }) => purpose === "implement")).toHaveLength(1);
        const [reviewer] = asked.filter(({ purpose }) => purpose === "review");
        expect(reviewer?.instructions).toContain(
          "The check sometimes refused this change once, and passed when it ran again on the same files.",
        );
        expect(reviewer?.instructions).toContain("FAIL store.test.ts: the hook timed out in 10000ms");
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );
});
