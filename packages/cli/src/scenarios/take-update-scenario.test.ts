import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mintToken } from "@boros/api";
import {
  type Application,
  type GateRunner,
  type ProjectConfig,
  ProjectConfigSchema,
  ServiceSchema,
} from "@boros/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overview, submit } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { VERSION } from "../constants.ts";
import { type Serving, serve, USUAL_PACES } from "../service/serve.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import {
  installTestProject,
  requestOf,
  scenarioSettings,
  type TestInstallation,
} from "../testing/installation.ts";
import { openUpdateBench, type UpdateBench } from "../testing/update-bench.ts";
import { commitOf } from "../updates/commit.ts";
import { readTrialOfUpdate } from "../updates/update-trial.ts";

const TIMEOUT_MS = 60_000;
const LOOK_EVERY_MS = 100;
const LISTEN = "127.0.0.1:0";
const FLAGS = ["--project", "/shop.json", "--listen", "[::1]:80"];
const [READING_EVERY_MS, DAILY_READING_LOOK_EVERY_MS, WATCHING_EVERY_MS, WATCHING, BACKUP_LOOK_EVERY_MS] =
  USUAL_PACES;

const ana = mintToken("ana");
const access = { tokens: [ana.entry] };
const asAna = { headers: { authorization: `Bearer ${ana.token}` } };

const served = vi.hoisted(() => ({ folder: "" }));
vi.mock("../updates/commit.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../updates/commit.ts")>();
  return { ...original, commitOf: (folder?: string) => original.commitOf(folder ?? served.folder) };
});

let bench: UpdateBench;
let library: TestInstallation;
let libraryWithHeldGate: ProjectConfig;
let app: Application;
let composed: Application[];
let serving: Serving | undefined;
let exitCodes: number[];
let said: string[];
let previous: string;
let starts: string;
let letGo: string;
beforeEach(async () => {
  bench = await openUpdateBench();
  library = await installTestProject();
  served.folder = bench.runtime.folder;
  exitCodes = [];
  said = [];
  previous = `${bench.runtime.folder}.previous`;
  starts = join(bench.root, "starts-of-held-gate");
  letGo = join(bench.root, "let-go");
  const heldGate = join(bench.root, "held-gate.mjs");
  writeFileSync(
    heldGate,
    [
      'import { appendFileSync, existsSync } from "node:fs";',
      'import { setTimeout as sleep } from "node:timers/promises";',
      `appendFileSync(${JSON.stringify(starts)}, \`\${process.pid}\\n\`);`,
      `while (existsSync(${JSON.stringify(starts)}) && !existsSync(${JSON.stringify(letGo)})) await sleep(10);`,
    ].join("\n"),
  );
  const gates = [{ name: "held", command: [process.execPath, heldGate] }];
  libraryWithHeldGate = ProjectConfigSchema.parse({ ...library.project, id: "library", gates });
  composed = [];
  app = composeBorosThatStarts();
});
afterEach(async () => {
  rmSync(starts, { force: true });
  try {
    await serving?.close();
    for (const { store } of composed) await store.close();
  } finally {
    serving = undefined;
    bench.remove();
    library.remove();
  }
});

function composeBorosThatStarts(): Application {
  const settings = scenarioSettings({
    routes: { implement: { runtime: "scripted" } },
    isolation: { gates: "open" },
    effectTries: { firstPauseSeconds: 2 },
    updateTrial: { proveWithinMinutes: 20, maxEndsBeforeProof: 4 },
  });
  const others = [libraryWithHeldGate];
  const boros = compose({ dataDir: join(bench.root, "data"), project: bench.project, others, settings });
  composed.push(boros);
  return boros;
}

async function serveFollowingTrunk(application: Application = app): Promise<Serving> {
  const { project, runtime, root } = bench;
  const followed = { project, doctorFlags: FLAGS, rehearsalFlags: FLAGS, runtime, everyMs: LOOK_EVERY_MS };
  const watching = {
    everyMs: WATCHING.everyMs,
    ending: { say: (line: string) => said.push(line), end: (code: number) => exitCodes.push(code) },
  };
  const open = await serve(
    application,
    join(root, "data"),
    access,
    LISTEN,
    READING_EVERY_MS,
    DAILY_READING_LOOK_EVERY_MS,
    WATCHING_EVERY_MS,
    watching,
    BACKUP_LOOK_EVERY_MS,
    followed,
  );
  serving = open;
  return open;
}

function gatesLosingSightOfHeldGate(gates: GateRunner): GateRunner {
  return {
    runRound: async (request) => {
      gates.runRound(request).catch(() => {});
      await waitOnTheClockUntil(() => existsSync(starts) && existsSync(bench.mark));
      throw new Error("The gate was lost sight of.");
    },
    evidenceOfFailedGate: (request) => gates.evidenceOfFailedGate(request),
    forgetRound: (ref) => gates.forgetRound(ref),
  };
}

function readStartsOfHeldGate(): number[] {
  return readFileSync(starts, "utf8").trimEnd().split("\n").map(Number);
}

describe("a boros that serves and follows its own trunk", () => {
  it(
    "runs a commit that enters the trunk after one restart, and keeps the version it had beside it",
    async () => {
      const { running, runtime } = bench;
      const first = await serveFollowingTrunk();
      await waitOnTheClockUntil(() => first.passes().lastIdleAt !== undefined);

      const tried = await bench.commitToTrunk("new\n");
      await waitOnTheClockUntil(() => exitCodes.length > 0);

      expect(exitCodes).toEqual([5]);
      expect(said).toEqual([
        expect.stringMatching(new RegExp(`^boros: took commit ${tried.slice(0, 10)} .*; ending so that `)),
      ]);
      await expect(fetch(`${first.url}/v1/service`, asAna)).rejects.toThrow();
      expect(bench.callsOfPrograms().slice(-2)).toEqual([
        expect.stringMatching(/ <doctor> <--project> <\/shop\.json> <--listen> <\[::1\]:80>$/),
        expect.stringMatching(
          / <doctor> <--rehearse> <--json> <--project> <\/shop\.json> <--listen> <\[::1\]:80>$/,
        ),
      ]);
      expect(commitOf(previous)).toBe(running);
      expect(readFileSync(join(previous, "said.txt"), "utf8")).toBe("old\n");
      expect(readFileSync(join(runtime.folder, "said.txt"), "utf8")).toBe("new\n");
      expect(existsSync(bench.copy)).toBe(false);
      expect(readTrialOfUpdate(join(bench.root, "data"))).toEqual({
        kind: "open",
        trial: {
          folder: runtime.folder,
          left: running,
          taken: tried,
          limits: { proveWithinMinutes: 20, maxEndsBeforeProof: 4 },
          timesStarted: 0,
        },
      });

      app = composeBorosThatStarts();
      const second = await serveFollowingTrunk();
      const answered = await fetch(`${second.url}/v1/service`, asAna);
      expect(ServiceSchema.parse(await answered.json())).toMatchObject({ version: VERSION, commit: tried });
      expect(await app.store.transaction((tx) => tx.installationRecords())).toEqual([
        { kind: "started", version: VERSION, commit: running, at: expect.any(Number) },
        { kind: "runtimeMoved", left: running, taken: tried, at: expect.any(Number) },
        { kind: "started", version: VERSION, commit: tried, at: expect.any(Number) },
      ]);
      await waitOnTheClockUntil(() => second.passes().lastIdleAt !== undefined);
      expect(exitCodes).toEqual([5]);
    },
    TIMEOUT_MS,
  );

  it(
    "finds again, after the restart, the gate that was under way before it, and its stream goes on",
    async () => {
      const note = requestOf("note", { title: "Add a note", path: "note.txt", content: "a note\n" });
      await submit(app, libraryWithHeldGate, note);
      await serveFollowingTrunk({ ...app, gates: gatesLosingSightOfHeldGate(app.gates) });
      await waitOnTheClockUntil(() => existsSync(starts));

      const tried = await bench.commitToTrunk("new\n");
      await waitOnTheClockUntil(() => exitCodes.length > 0);
      const [gate] = readStartsOfHeldGate();
      expect(process.kill(Number(gate), 0)).toBe(true);

      app = composeBorosThatStarts();
      const second = await serveFollowingTrunk();
      const answered = await fetch(`${second.url}/v1/service`, asAna);
      expect(ServiceSchema.parse(await answered.json())).toMatchObject({ commit: tried });
      writeFileSync(letGo, "");
      await waitOnTheClockUntil(async () =>
        (await overview(app)).some((line) => /^note {2}merged at /.test(line)),
      );

      expect(readStartsOfHeldGate()).toEqual([gate]);
      expect(exitCodes).toEqual([5]);
    },
    TIMEOUT_MS,
  );
});
