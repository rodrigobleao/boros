import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { containersWork } from "@boros/container-docker";
import { TEST_IMAGE } from "@boros/container-docker/testing";
import { sandboxWorks } from "@boros/sandbox-srt";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { EVIDENCE_FOLDER } from "../constants.ts";
import type { Settings } from "../installation/settings.ts";
import {
  installTestProject,
  requestOf,
  scenarioSettings,
  type TestInstallation,
} from "../testing/installation.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 60_000;

/** A gate that prints the change it was told of, between two marks, and passes. */
const SHOW =
  'const { readFileSync } = require("node:fs"); console.log("<<" + readFileSync(process.env.BOROS_PATCH, "utf8") + ">>")';

/** A gate that passes only if it can read the change it was told of and cannot write it. */
const READ_NOT_WRITE = `const fs = require("node:fs");
const patch = process.env.BOROS_PATCH;
if (!fs.readFileSync(patch, "utf8").includes("+a book")) process.exit(3);
try { fs.appendFileSync(patch, "+planted"); process.exit(4); } catch { process.exit(0); }`;

const books = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n" },
);

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

function withGate(name: string, command: string[], more: object = {}): ProjectConfig {
  return ProjectConfigSchema.parse({ ...installed.project, gates: [{ name, command }], ...more });
}

/** Delivers the request to a project, and answers the overview. */
async function deliver(project: ProjectConfig, settings: Settings = installed.settings): Promise<string[]> {
  const app = compose({ ...installed, project, settings });
  try {
    await submit(app, project, books);
    await work(app, installed.dataDir);
    return await overview(app);
  } finally {
    await app.store.close();
  }
}

/**
 * What the one gate of the project printed in each of its rounds, the oldest round first. A round
 * is named by the effect that asked for it, which says nothing of when, so the files are put in the
 * order they were written.
 */
function printedBy(gate: string): string[] {
  const rounds = join(installed.dataDir, EVIDENCE_FOLDER, "books");
  return readdirSync(rounds)
    .map((round) => join(rounds, round, `1-${gate}`, "output.log"))
    .filter((file) => existsSync(file))
    .sort((one, other) => statSync(one).mtimeMs - statSync(other).mtimeMs)
    .map((file) => readFileSync(file, "utf8"));
}

/** The lines of what a gate printed that add a line to a file, or name a file after the change. */
function added(printed: string | undefined): string[] {
  return (printed ?? "").split("\n").filter((line) => line.startsWith("+"));
}

describe("the gates of a stream, with real git and a real database", () => {
  it(
    "are told what the stream changes when they run: the steps before, and the work of this one",
    async () => {
      const lines = await deliver(withGate("show", ["node", "-e", SHOW]));

      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at [0-9a-f]{10} /)]);
      const [afterFirst, afterSecond] = printedBy("show");
      expect(added(afterFirst)).toEqual(["+++ b/model.txt", "+a book"]);
      expect(added(afterSecond)).toEqual(["+++ b/endpoint.txt", "+GET /books", "+++ b/model.txt", "+a book"]);
      // A stream that is in the trunk leaves nothing of it behind.
      expect(readdirSync(join(installed.dataDir, "workspaces", ".exports"))).toEqual([]);
    },
    TIMEOUT_MS,
  );
});

const scratch = mkdtempSync(join(tmpdir(), "boros-probe-"));
const canSandbox = await sandboxWorks(scratch, IsolationSchema.parse({}));
rmSync(scratch, { recursive: true, force: true });

describe.skipIf(!canSandbox)("the gates of a stream, held in a sandbox", () => {
  it(
    "read what the stream changes, and cannot write it",
    async () => {
      const sandboxed = scenarioSettings({ routes: { implement: { runtime: "scripted" } } });
      const lines = await deliver(withGate("reads", ["node", "-e", READ_NOT_WRITE]), sandboxed);
      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at [0-9a-f]{10} /)]);
    },
    TIMEOUT_MS,
  );
});

const canContain = await containersWork(TEST_IMAGE);

describe.skipIf(!canContain)("the gates of a stream, each in a container", () => {
  it(
    "read what the stream changes at the place they are told, and cannot write it",
    async () => {
      const check = [
        'grep -q "^+a book$" "$BOROS_PATCH" || exit 3',
        '(echo planted >> "$BOROS_PATCH") 2>/dev/null && exit 4',
        'echo "told of $BOROS_PATCH"',
      ].join("; ");
      const project = withGate("reads", ["sh", "-c", check], { container: { image: TEST_IMAGE } });
      const lines = await deliver(project);

      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at [0-9a-f]{10} /)]);
      expect(printedBy("reads")[0]).toContain("told of /src.patch");
    },
    TIMEOUT_MS,
  );
});
