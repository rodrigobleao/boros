import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { IsolationSchema } from "@boros/application";
import { startOf } from "@boros/jobs";
import { pidWrittenIn, waitUntilGone } from "@boros/jobs/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { lookAtSandbox } from "../sandbox-look.ts";
import { holdNodeUntilFileIsThere } from "../testing/holder-that-waits.ts";

const SCRIPT = join(import.meta.dirname, "..", "testing", "look-that-lasts.ts");
const TIMEOUT_MS = 120_000;

const AS_IT_SHOULD_BE = { kind: "as-it-should-be" };
const PROVEN_AND_CLEARED = {
  probe: {
    kind: "made",
    works: { node: AS_IT_SHOULD_BE, git: AS_IT_SHOULD_BE },
    fences: {
      "read-home": AS_IT_SHOULD_BE,
      "write-outside": AS_IT_SHOULD_BE,
      "write-repository": AS_IT_SHOULD_BE,
      connect: AS_IT_SHOULD_BE,
    },
  },
  notCleared: [],
};

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-killed-look-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let bench: string;
let temporaryFolder: string;
let started: { looks: ChildProcess[]; held: number[] };
beforeEach(() => {
  bench = mkdtempSync(join(root, "bench-"));
  temporaryFolder = join(bench, "temporary");
  mkdirSync(temporaryFolder);
  started = { looks: [], held: [] };
});
afterEach(async () => {
  for (const look of started.looks) look.kill("SIGKILL");
  for (const pid of started.held) {
    if ((await startOf(pid)) !== undefined) process.kill(pid, "SIGKILL");
  }
});

async function startLookThatLasts(name: string) {
  const pidFile = join(bench, `${name}.pid`);
  const goFile = join(bench, `${name}.go`);
  const look = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", SCRIPT, pidFile, goFile], {
    env: { ...process.env, TMPDIR: temporaryFolder },
    stdio: ["ignore", "pipe", "inherit"],
  });
  started.looks.push(look);
  const ended = once(look, "exit");
  const printed = text(look.stdout);
  const endedTooEarly = ended.then(async () => {
    throw new Error(`The look ended before its command was held: ${await printed}`);
  });
  const held = await Promise.race([pidWrittenIn(pidFile), endedTooEarly]);
  started.held.push(held);
  const folder = readdirSync(temporaryFolder).find((one) =>
    one.startsWith(`boros-sandbox-look-${look.pid}-`),
  );
  if (folder === undefined) throw new Error("The look has no folder that names its process.");
  return { look, ended, printed, held, folder, letItEnd: () => writeFileSync(goFile, "") };
}

function pidOfJobInFolder(folder: string, job: string): number {
  const file = join(temporaryFolder, folder, "probed-home", "jobs", job, "job.json");
  return z.object({ pid: z.number() }).parse(JSON.parse(readFileSync(file, "utf8"))).pid;
}

async function lookNext() {
  const goFile = join(bench, "next.go");
  writeFileSync(goFile, "");
  return lookAtSandbox(IsolationSchema.parse({}), {
    machine: { temporaryFolder: () => temporaryFolder },
    probe: { sandbox: holdNodeUntilFileIsThere(join(bench, "next.pid"), goFile) },
  });
}

describe("a look at the sandbox that is killed in the middle", () => {
  it.each(["SIGKILL", "SIGTERM", "SIGINT"] as const)(
    "ends at once by %s, and the next look clears its folder and its processes and leaves those of a look under way",
    async (signal) => {
      const [killed, beside] = await Promise.all([
        startLookThatLasts("killed"),
        startLookThatLasts("beside"),
      ]);
      killed.look.kill(signal);
      expect(await killed.ended).toEqual([null, signal]);
      const leader = pidOfJobInFolder(killed.folder, "node");
      expect(await startOf(killed.held)).toBeDefined();
      expect(await startOf(leader)).toBeDefined();

      expect(await lookNext()).toEqual(PROVEN_AND_CLEARED);

      await waitUntilGone(killed.held);
      await waitUntilGone(leader);
      expect(readdirSync(temporaryFolder)).toEqual([beside.folder]);
      expect(await startOf(beside.held)).toBeDefined();

      beside.letItEnd();
      expect(await beside.ended).toEqual([0, null]);
      expect(JSON.parse(await beside.printed)).toEqual(PROVEN_AND_CLEARED);
      expect(readdirSync(temporaryFolder)).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
