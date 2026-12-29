import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectJob, nodeJob, reapJob, startJob } from "@boros/jobs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCK_FILE, RUNS_FOLDER } from "../constants.ts";
import { workingIn } from "../installation/instance-lock.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import { type StartOfEntry, startEntryOnTrial } from "../testing/entry-on-trial.ts";
import { prepareJudgeOf } from "../testing/judge-bench.ts";
import { REAL_JUDGE, startLauncherOverTrial } from "../testing/launched-trial.ts";
import { FINDS_ALL_WELL, openTrialBench, type StandIn, type TrialBench } from "../testing/trial-bench.ts";
import { commandLineOfVersionIn } from "../updates/runtime-folders.ts";
import { type ServedVersion, startServedVersion } from "../updates/served-version.ts";

vi.setConfig({ testTimeout: 120_000 });

const INSTANCE_LOCK = new URL("../installation/instance-lock.ts", import.meta.url).href;
const LASTING_JOB = fileURLToPath(new URL("../testing/lasting-job.ts", import.meta.url));

const WORKS: StandIn = {
  serve: `
  const { createServer } = await import("node:http");
  const { acquireInstanceLock } = await import(${JSON.stringify(INSTANCE_LOCK)});
  const [, dataDir, , listen] = flags;
  const lock = await acquireInstanceLock(dataDir);
  process.once("SIGTERM", () => { lock.release(); console.log("told to end"); process.exit(0); });
  const server = createServer((asked, answer) => { answer.statusCode = asked.url === "/healthz" ? 200 : 404; answer.end(); });
  server.listen(Number(listen.split(":")[1]), "127.0.0.1", () => {
    writeFileSync(dataDir + "/first-pass.json", JSON.stringify(lock.holder));
    console.log("serving");
  });`,
  doctor: `appendFileSync("doctors", "asked ");${FINDS_ALL_WELL}`,
};

let bench: TrialBench;
let entries: StartOfEntry[] = [];
afterEach(async () => {
  for (const { program, ended } of entries) {
    program.kill("SIGTERM");
    await ended;
  }
  entries = [];
  bench.remove();
});

async function findFreePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  return address.port;
}

async function followUntilItServes(entry: StartOfEntry): Promise<StartOfEntry> {
  entries.push(entry);
  await waitOnTheClockUntil(() => entry.printed.output === "serving\n");
  return entry;
}

function startOnPort(port: number): Promise<StartOfEntry> {
  const words = [bench.folder, "--data", bench.dataDir, "--listen", `127.0.0.1:${port}`];
  return followUntilItServes(startEntryOnTrial(bench, { words }));
}

async function killVersionAtWork(): Promise<void> {
  const worker = await workingIn(bench.dataDir);
  if (worker === undefined) throw new Error("No version is at work.");
  process.kill(worker.pid, "SIGKILL");
}

describe("the program that serves a version on trial, with a version that works", () => {
  it("closes the trial once it proved itself, and serves it again without a judgement when it ends later", async () => {
    bench = await openTrialBench({ taken: WORKS }, { proveWithinMinutes: 10, maxEndsBeforeProof: 0 });
    const port = await findFreePort();
    const first = await startOnPort(port);
    await waitOnTheClockUntil(() => bench.trial() === undefined);
    const doctors = () => readFileSync(join(bench.root, "doctors"), "utf8");
    expect(doctors()).toBe("asked ");

    await killVersionAtWork();

    expect(await first.ended).toBe(137);
    const second = await startOnPort(port);
    second.program.kill("SIGTERM");
    expect(await second.ended).toBe(0);
    expect(second.printed).toEqual({ output: "serving\ntold to end\n", errorOutput: "" });
    expect(first.printed.errorOutput).toBe("");
    expect(doctors()).toBe("asked ");
    expect(bench.commits()).toEqual({ runtime: bench.taken, previous: bench.left, discarded: undefined });
  });
});

describe("the service, with a version that proved itself", () => {
  it("starts it again when it ends later, and never goes back from it", async () => {
    const limits = { proveWithinMinutes: 10, maxEndsBeforeProof: 0 };
    bench = await openTrialBench({ previous: { serve: "", judge: REAL_JUDGE }, taken: WORKS }, limits);
    const listen = `127.0.0.1:${await findFreePort()}`;
    const first = await followUntilItServes(startLauncherOverTrial(bench, { listen }));
    await waitOnTheClockUntil(() => bench.trial() === undefined);

    await killVersionAtWork();

    expect(await first.ended).toBe(137);
    const second = await followUntilItServes(startLauncherOverTrial(bench, { listen }));
    second.program.kill("SIGTERM");
    expect(await second.ended).toBe(0);
    expect(second.printed).toEqual({ output: "serving\ntold to end\n", errorOutput: "" });
    expect(first.printed.errorOutput).toBe("");
    expect(bench.commits()).toEqual({ runtime: bench.taken, previous: bench.left, discarded: undefined });
  });
});

describe("a version given up while it serves", () => {
  it("is told to end and closes, while a run under way goes on", async () => {
    bench = await openTrialBench({ taken: WORKS });
    const judging = prepareJudgeOf(bench);
    judging.wrong.api = "Its API did not answer.";
    const run = join(bench.dataDir, RUNS_FOLDER, "stream-1", "run-1");
    const flags = ["--data", bench.dataDir, "--listen", `127.0.0.1:${await findFreePort()}`];
    const args = [commandLineOfVersionIn(bench.folder), "serve", ...flags];
    const printed: string[] = [];
    const keep = (text: string) => printed.push(text);
    let version: ServedVersion | undefined;
    try {
      await startJob(run, nodeJob(LASTING_JOB, [run]));

      const exitCode = await judging.judge({
        startServe: () => {
          const command = { program: process.execPath, args };
          version = startServedVersion(command, { writeOutput: keep, writeErrorOutput: () => {} });
          return version;
        },
        wait: async (ms) => {
          await waitOnTheClockUntil(() => printed.includes("serving\n"));
          judging.clock.advance(ms);
        },
      });

      expect(exitCode).toBe(0);
      expect(printed.join("")).toBe("serving\ntold to end\n");
      expect(await inspectJob(run)).toMatchObject({ state: "running" });
      expect(existsSync(join(bench.dataDir, LOCK_FILE))).toBe(false);
      expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
      expect(judging.told).toHaveLength(1);
    } finally {
      version?.tellToEnd();
      await reapJob(run);
    }
  });
});
