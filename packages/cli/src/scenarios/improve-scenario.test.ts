import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, streamOf, summaryOver } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { PROPOSALS_VARIABLE } from "@boros/runtime-scripted";
import { fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { historyLines } from "../history/history.ts";
import { summaryLines } from "../reports/summary.ts";
import {
  installTestProject,
  requestOf,
  type TestInstallation,
  withoutReplan,
} from "../testing/installation.ts";

/** This test runs real git, a real database, real commands and the process of each run. */
const TIMEOUT_MS = 120_000;

const OWN = StreamIdSchema.parse("improve-note-the-gate");

/** What was measured that the proposal quotes, and the whole fact that it is found in. */
const QUOTED = "broken, attempts_exhausted";
const FACT =
  "parked: broken, attempts_exhausted » 1 time. The last time: The scripted analyst stops a work whose step used every try.";

/** The request that the scripted proposer makes: its intent is a plan, which is what the scripted planner reads. */
const INTENT = JSON.stringify({
  steps: [
    {
      title: "Note why the gate refuses",
      instructions: JSON.stringify({
        actions: [{ kind: "write", path: "notes.txt", content: "The gate refuses a file that says so.\n" }],
      }),
    },
  ],
  assumptions: [],
});
const PROPOSALS = JSON.stringify({
  proposals: [{ name: "Note the gate", intent: INTENT, evidence: [QUOTED] }],
});

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

/**
 * Works on the project as it is given, until nothing is left to do, and answers the overview.
 * Nothing is planned again here: the stream that the gate refuses is parked for that refusal.
 */
async function worked(project: ProjectConfig, ask?: ReturnType<typeof requestOf>): Promise<string[]> {
  const app = compose({ ...withoutReplan(installed), project });
  try {
    if (ask) await submit(app, project, ask);
    await work(app, installed.dataDir);
    return await overview(app);
  } finally {
    await app.store.close();
  }
}

/** The runs in which a proposer was asked, by the folders they left. */
function proposerRuns(): string[] {
  const folder = join(installed.dataDir, "runs", "shop");
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.startsWith("propose-")) : [];
}

describe("a project whose log holds a parked stream and a gate that refused", () => {
  it(
    "is asked nothing by boros until it says improve; then gets one request from what was measured, which reaches the trunk, and no more that day",
    async () => {
      const scripted = { environment: { [PROPOSALS_VARIABLE]: PROPOSALS } };
      const silent = ProjectConfigSchema.parse({ ...installed.project, ...scripted });
      const improving = ProjectConfigSchema.parse({ ...silent, improve: { perDay: 1, open: 1 } });
      const broken = requestOf("broken", {
        title: "Write a broken file",
        path: "bad.txt",
        content: "BROKEN",
      });

      // Without the key nothing is proposed, however often boros works and whatever went wrong.
      expect(await worked(silent, broken)).toEqual([
        expect.stringMatching(/^broken {2}parked: attempts_exhausted/),
      ]);
      expect(await worked(silent)).toHaveLength(1);
      expect(proposerRuns()).toEqual([]);

      // With it, boros asks for one change from what it measured, and carries it out like any other.
      const lines = await worked(improving);
      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatch(/^improve-note-the-gate {2}merged at [0-9a-f]{10} {2}\(3 sessions, /);
      const { repository } = installed.project;
      expect(await fileAt(repository, "main", "notes.txt")).toBe("The gate refuses a file that says so.");
      expect(await subjectsOf(repository, "main")).toEqual([
        "Note why the gate refuses",
        "Start the project",
      ]);
      expect(proposerRuns()).toHaveLength(1);

      const app = compose({ ...installed, project: improving });
      try {
        const history = historyLines((await streamOf(app, improving, OWN))?.history ?? []);
        expect(history[0]).toContain("  stream opened by boros itself: {");
        expect(history[1]).toBe(`  rests on: ${FACT}`);
        expect(history.some((line) => line.includes("review passed, round 1"))).toBe(true);

        const summary = summaryLines(await summaryOver(app, improving, 1));
        const at = summary.indexOf("asked by boros itself, and what each request rests on:");
        expect(summary[at + 1]).toMatch(/^ {2}improve-note-the-gate \(.*\) {2}merged$/);
        expect(summary[at + 2]).toBe(`    - ${FACT}`);
        // The look that asked for the stream is counted too, with what it consumed.
        expect(summary).toContainEqual(
          expect.stringMatching(/^looks: 1 look at the evidence, 1 of them asked for work: /),
        );
      } finally {
        await app.store.close();
      }

      // Asked again the same day, past its count: nothing is proposed, and no proposer is asked.
      expect(await worked(improving)).toEqual(lines);
      expect(proposerRuns()).toHaveLength(1);
    },
    TIMEOUT_MS,
  );
});
