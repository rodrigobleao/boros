import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { commitAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { overview, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { EVIDENCE_FOLDER } from "../constants.ts";
import { installTestProject, requestOf, type TestInstallation } from "../testing/installation.ts";

const TIMEOUT_MS = 60_000;

const leaveFile = (name: string) => ["node", "-e", `require("node:fs").writeFileSync("${name}", "left\\n")`];

const LOOK_AROUND = `const { execFileSync } = require("node:child_process");
const trunk = execFileSync("git", ["-C", process.argv[1], "rev-parse", "main"], { encoding: "utf8" });
const files = require("node:fs").readdirSync(".").sort();
console.log(JSON.stringify({ folder: process.cwd(), files, trunk: trunk.trim() }));`;

const SeenSchema = z.object({ folder: z.string(), files: z.array(z.string()), trunk: z.string() });

const ignoring = requestOf("books", {
  title: "Ignore what the commands leave",
  path: ".gitignore",
  content: "installed.txt\nleft-by-check.txt\n",
});

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

function readWhatUnheldGateSaw() {
  const rounds = join(installed.dataDir, EVIDENCE_FOLDER, "books");
  return readdirSync(rounds)
    .flatMap((round) => readdirSync(join(rounds, round)).map((gate) => join(rounds, round, gate)))
    .filter((gate) => gate.endsWith("-look"))
    .map((gate) => SeenSchema.parse(JSON.parse(readFileSync(join(gate, "output.log"), "utf8"))));
}

it(
  "an unheld gate runs once, in a copy of the files of the sealed commit and not in the workspace, and only then does the change enter",
  async () => {
    const { repository } = installed.project;
    const project = ProjectConfigSchema.parse({
      ...installed.project,
      setup: [{ name: "install", command: leaveFile("installed.txt") }],
      gates: [
        { name: "look", command: ["node", "-e", LOOK_AROUND, repository], unheld: true },
        { name: "check", command: leaveFile("left-by-check.txt") },
      ],
    });
    const before = await commitAt(repository, "main");
    const app = compose({ ...installed, project });
    try {
      const { stream } = await submit(app, project, ignoring);
      await work(app, installed.dataDir);

      expect(await overview(app)).toEqual([expect.stringMatching(/^books {2}merged at [0-9a-f]{10} /)]);
      const exports = join(realpathSync(installed.dataDir), "workspaces", ".exports");
      expect(readWhatUnheldGateSaw()).toEqual([
        {
          folder: join(exports, "books"),
          files: [".gitignore", "README.md", "check.mjs", "installed.txt", "prices.txt"],
          trunk: before,
        },
      ]);
      const history = (await app.store.transaction((tx) => tx.eventsOf(stream))).map(({ body }) => body);
      const entered = await commitAt(repository, "main");
      expect(entered).not.toBe(before);
      expect(history.filter(({ type }) => type === "StepSealed")).toMatchObject([{ commit: entered }]);
      expect(history.filter(({ type }) => type === "GatesPassed")).toEqual([
        expect.objectContaining({ purpose: "step", gates: ["check"] }),
        {
          type: "GatesPassed",
          purpose: "entry",
          commit: entered,
          gates: ["look"],
          times: [
            { gate: "install", tookMs: expect.any(Number), limitMs: 300_000 },
            { gate: "look", tookMs: expect.any(Number), limitMs: 300_000 },
          ],
        },
      ]);
      expect(readdirSync(exports)).toEqual([]);
    } finally {
      await app.store.close();
    }
  },
  TIMEOUT_MS,
);
