import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { mintToken } from "@boros/api";
import {
  type Application,
  type RefusalOfUpdateRead,
  ServiceSchema,
  summaryOver,
  type WorkStore,
} from "@boros/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compose } from "../commands/compose.ts";
import { EXIT_OK, VERSION } from "../constants.ts";
import { summaryLines } from "../reports/summary.ts";
import { type Serving, serve, USUAL_PACES } from "../service/serve.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import { installTestProject, scenarioSettings, TEST_POLICY_FILE } from "../testing/installation.ts";
import { writeShellProgram } from "../testing/programs.ts";
import { type FakePrograms, openUpdateBench, type UpdateBench } from "../testing/update-bench.ts";
import { afterAPaceOf } from "../testing/witness.ts";
import { RUNTIME_OF_THIS_BOROS, SelfUpdates } from "../updates/self-updates.ts";

const TIMEOUT_MS = 60_000;
const LOOK_EVERY_MS = 10;
const LISTEN = "127.0.0.1:0";
const FLAGS = ["--project", "/shop.json", "--listen", "[::1]:80"];
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");

const ana = mintToken("ana");
const access = { tokens: [ana.entry] };

const served = vi.hoisted(() => ({ folder: "", timesAsked: 0 }));
vi.mock("../updates/commit.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../updates/commit.ts")>();
  return {
    ...original,
    commitOf: (folder?: string) => {
      if (folder !== undefined) return original.commitOf(folder);
      served.timesAsked += 1;
      return original.commitOf(served.folder);
    },
  };
});

let bench: UpdateBench;
let app: Application;
let serving: Serving | undefined;
beforeEach(async () => {
  bench = await openUpdateBench();
  served.folder = bench.runtime.folder;
  served.timesAsked = 0;
  const settings = scenarioSettings({
    routes: { implement: { runtime: "scripted" } },
    isolation: { gates: "open" },
  });
  app = compose({ dataDir: join(bench.root, "data"), project: bench.project, settings });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await serving?.close();
  serving = undefined;
  await app.store.close();
  bench.remove();
});

async function serveFollowingTrunk(store: WorkStore = app.store): Promise<Serving> {
  const { project, runtime, root } = bench;
  const followed = { project, doctorFlags: FLAGS, rehearsalFlags: FLAGS, runtime, everyMs: LOOK_EVERY_MS };
  const open = await serve({ ...app, store }, join(root, "data"), access, LISTEN, ...USUAL_PACES, followed);
  serving = open;
  return open;
}

function readInstallationRecords() {
  return app.store.transaction((tx) => tx.installationRecords());
}

async function readKindsOfRecords(): Promise<string[]> {
  return (await readInstallationRecords()).map((record) => record.kind);
}

function storeHoldingLookAskingForRefusal(store: WorkStore) {
  const notRefused: RefusalOfUpdateRead = { kind: "none" };
  const asked = Promise.withResolvers<void>();
  const letGo = Promise.withResolvers<void>();
  const holding: WorkStore = {
    close: () => store.close(),
    transaction: async (work) => {
      const answer = await store.transaction(work);
      if (isDeepStrictEqual(answer, notRefused)) {
        asked.resolve();
        await letGo.promise;
      }
      return answer;
    },
  };
  return { holding, asked: asked.promise, letGo: () => letGo.resolve() };
}

describe("a boros that serves and follows its own trunk", () => {
  it.each<[string, keyof FakePrograms, string]>([
    ["install", "pnpm", "could not be installed"],
    ["doctor", "node", "was refused by its doctor"],
  ])(
    "goes on serving the version it had when a commit that enters the trunk fails its %s",
    async (stage, program, refusal) => {
      const { running, runtime, copy } = bench;
      const before = bench.filesOfRuntime();
      bench.writePrograms({ [program]: "echo looking\necho broken >&2\nexit 3" });
      const open = await serveFollowingTrunk();

      const tried = await bench.commitToTrunk("new\n");
      await waitOnTheClockUntil(async () => (await readKindsOfRecords()).includes("updateRefused"));
      await waitOnTheClockUntil(() => !existsSync(copy));

      const answered = await fetch(`${open.url}/v1/service`, {
        headers: { authorization: `Bearer ${ana.token}` },
      });
      expect(ServiceSchema.parse(await answered.json())).toMatchObject({ version: VERSION, commit: running });
      const said = `broken\nlooking\n${runtime[program]} ended with 3.`;
      expect(await readInstallationRecords()).toEqual([
        { kind: "started", version: VERSION, commit: running, at: expect.any(Number) },
        { kind: "updateRefused", running, tried, stage, said, at: expect.any(Number) },
      ]);
      expect(served.timesAsked).toBe(1);
      expect(bench.filesOfRuntime()).toEqual(before);

      const lines = summaryLines(await summaryOver(app, bench.project, 1));
      const title = lines.indexOf("updates of boros that were refused:");
      expect(lines.slice(title + 1, title + 5)).toEqual([
        expect.stringMatching(
          new RegExp(
            `^ {2}\\S+ {2}commit ${tried.slice(0, 10)} ${refusal}, and ${running.slice(0, 10)} went on running\\. The last it said:$`,
          ),
        ),
        "    broken",
        "    looking",
        `    ${runtime[program]} ended with 3.`,
      ]);
    },
    TIMEOUT_MS,
  );

  it(
    "ends the passes of its work while a commit is prepared, and ends that preparation when it is closed",
    async () => {
      const underWay = join(bench.root, "under-way");
      bench.writePrograms({
        pnpm: `echo $$ > '${underWay}.part'\nmv '${underWay}.part' '${underWay}'\nsleep 600`,
      });
      await bench.commitToTrunk("new\n");
      const open = await serveFollowingTrunk();
      await waitOnTheClockUntil(() => existsSync(underWay));
      const installing = Number(readFileSync(underWay, "utf8"));
      await waitOnTheClockUntil(() => {
        const passes = open.passes();
        return passes.underWay === undefined && passes.lastEndedAt !== undefined;
      });
      expect(process.kill(installing, 0)).toBe(true);

      await open.close();
      serving = undefined;

      expect(() => process.kill(installing, 0)).toThrow("ESRCH");
      expect(await readKindsOfRecords()).toEqual(["started"]);
      expect(existsSync(bench.mark)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "is closed only once the look under way has ended",
    async () => {
      await bench.commitToTrunk("new\n");
      const { holding, asked, letGo } = storeHoldingLookAskingForRefusal(app.store);
      const open = await serveFollowingTrunk(holding);
      await asked;

      const order: string[] = [];
      const closing = open.close().then(() => order.push("closed"));
      serving = undefined;
      await afterAPaceOf(LOOK_EVERY_MS, waitOnTheClockUntil);
      order.push("the look goes on");
      letGo();
      await closing;

      expect(order).toEqual(["the look goes on", "closed"]);
    },
    TIMEOUT_MS,
  );
});

describe("a boros that serves and was given no trunk to follow", () => {
  it(
    "never looks at one",
    async () => {
      const look = vi.spyOn(SelfUpdates.prototype, "lookAtFollowedTrunk");
      await bench.commitToTrunk("new\n");
      const open = await serve(app, join(bench.root, "data"), access, LISTEN);
      serving = open;
      await waitOnTheClockUntil(() => open.passes().lastIdleAt !== undefined);

      expect(look).not.toHaveBeenCalled();
      expect(await readKindsOfRecords()).toEqual(["started"]);
      expect(existsSync(bench.copy)).toBe(false);
    },
    TIMEOUT_MS,
  );
});

describe("boros serve, given a project that says selfUpdate beside one that does not", () => {
  it(
    "follows the trunk of the one that says so, from the folder of its own code",
    async () => {
      const installed = await installTestProject();
      try {
        const { folder, project } = installed;
        writeFileSync(join(folder, "shop.json"), JSON.stringify(project));
        writeFileSync(
          join(folder, "blog.json"),
          JSON.stringify({ ...project, id: "blog", selfUpdate: true }),
        );
        writeFileSync(join(folder, "policy.yaml"), TEST_POLICY_FILE);
        const programs = join(folder, "programs");
        mkdirSync(programs);
        writeShellProgram(
          programs,
          "git",
          `case "$*" in "-C "*" rev-parse HEAD") exit 1 ;; esac\nexport PATH='${process.env["PATH"]}'\nexec git "$@"`,
        );
        const files = ["--project", "shop.json", "--project", "blog.json", "--policy", "policy.yaml"];
        const child = spawn(
          process.execPath,
          [
            "--disable-warning=ExperimentalWarning",
            BOROS,
            "serve",
            ...files,
            "--data",
            "data",
            "--listen",
            LISTEN,
          ],
          {
            cwd: folder,
            env: { ...process.env, PATH: `${programs}:${process.env["PATH"]}` },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const closed = once(child, "close");
        let printed = "";
        child.stdout.on("data", (chunk) => {
          printed += chunk;
        });
        let errors = "";
        child.stderr.on("data", (chunk) => {
          errors += chunk;
        });
        const runtime = realpathSync(RUNTIME_OF_THIS_BOROS.folder);
        const trouble = `boros: The trunk of the project blog is not followed: it is not known which commit the runtime ${runtime} is at.\n`;
        try {
          await waitOnTheClockUntil(() => printed.includes("listening on ") && errors.includes(trouble));
        } finally {
          child.kill("SIGTERM");
        }
        expect(await closed).toEqual([EXIT_OK, null]);
      } finally {
        installed.remove();
      }
    },
    TIMEOUT_MS,
  );
});
