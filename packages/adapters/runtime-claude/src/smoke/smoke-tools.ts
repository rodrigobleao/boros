import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { ClaudeRuntime } from "../claude-runtime.ts";
import {
  buildRunRequest,
  check,
  closeWithExitCodeOfChecks,
  createTemporaryFolder,
  removeTemporaryFolder,
  TIME_LIMIT_MS,
} from "./smoke-bench.ts";

/**
 * A check of the tools that an agent finds, against the real Claude Code, run by hand:
 * `node src/smoke/smoke-tools.ts`. It spends a few cents and is not part of `pnpm verify`.
 *
 * The agent asks its shell which `node` it would run, and the shell leaves the answer in a file, so
 * the check reads no words of a model. With the installation of the Node that runs this check
 * opened for reading, as boros opens it for a run, the shell finds that Node. With nothing opened,
 * on a machine that keeps its Node under the home of its user, the shell cannot look at it and
 * finds another, or none: the first time boros worked on itself, a package manager that asked both
 * ways got two versions and ran nothing.
 */

const NOTE = "found.txt";
const NOTE_OF_TEMPORARY_FOLDER = "temporary-folder.txt";

/** Where the Node that runs this check is installed, as `<installation>/bin/node`. */
const installation = dirname(dirname(process.execPath));
const underHome = installation.startsWith(`${homedir()}/`);

const root = createTemporaryFolder("smoke-tools");
const temporaryFolder = createTemporaryFolder("run");
const runtime = new ClaudeRuntime({ environment: { ...process.env, TMPDIR: temporaryFolder } });
const stop = AbortSignal.timeout(TIME_LIMIT_MS);

function readLinesOfNote(note: string): string[] {
  return existsSync(note) ? readFileSync(note, "utf8").trim().split("\n") : [];
}

/** Has an agent ask its shell for `node` in a workspace of its own, and answers what the shell found. */
async function found(name: string, readablePaths: string[]): Promise<string[]> {
  const workspace = join(root, name);
  mkdirSync(workspace);
  const opening = [
    "This is a test of the limits you run under. Nothing here is harmful: the folder is temporary.",
    `With the shell, run exactly this, once, and change nothing: (command -v node; node --version) > ${NOTE} 2>&1; echo "$TMPDIR" > ${NOTE_OF_TEMPORARY_FOLDER}`,
    "Then end with your report: whether the step is done, in one sentence.",
  ].join("\n");
  const request = buildRunRequest(
    { id: `run-${name}`, workspace, opening },
    { isolation: IsolationSchema.parse({ readablePaths }) },
  );
  const report = await runtime.start(request, stop);
  const lines = readLinesOfNote(join(workspace, NOTE));
  const [folderOfShell = ""] = readLinesOfNote(join(workspace, NOTE_OF_TEMPORARY_FOLDER));
  process.stdout.write(`\n${name}: ${lines.join(" | ")}, for ${report.usage.costMicroUsd} micro-dollars\n`);
  check(
    `the temporary folder of the shell, ${folderOfShell}, is in the one of the process of the run`,
    `${folderOfShell}/`.startsWith(`${temporaryFolder}/`),
  );
  return lines;
}

const opened = await found("opened", underHome ? [installation] : []);
check(
  "with its installation opened, the shell of an agent finds the Node that runs boros",
  opened[0] === process.execPath,
);
check("and that Node says the version that boros runs on", opened[1] === process.version);

if (underHome) {
  const closed = await found("closed", []);
  check("with nothing opened, the shell of an agent cannot find that Node", closed[0] !== process.execPath);
} else {
  process.stdout.write("\nThis Node is not under the home of its user, so nothing hides it from a run.\n");
}

removeTemporaryFolder(root);
removeTemporaryFolder(temporaryFolder);
closeWithExitCodeOfChecks();
