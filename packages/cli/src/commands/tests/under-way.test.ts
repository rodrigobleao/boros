import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type EffectRef, type GateRequest, GateSpecSchema } from "@boros/application";
import { describeUnderWay, runRequest } from "@boros/application/testing";
import { afterAll, afterEach, vi } from "vitest";
import { adaptersOverFolder } from "../../testing/adapters-over-folder.ts";
import { COUNT_FILE_VARIABLE } from "../../testing/count-file-variable.ts";
import { useTemporaryFolderInside } from "../../testing/temporary-folders-of-runs.ts";
import { WorkLeftRunning } from "../../testing/work-left-running.ts";
import { underWayOf } from "../compose.ts";

// Every case starts processes and waits for them to end.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-under-way-"));
useTemporaryFolderInside(root);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const POLL_MS = 50;
/** Enough looks for a cold start of Node, many times over. */
const LOOKS = 400;

/** A gate that goes on longer than any test waits for it. */
const LASTING_GATE = GateSpecSchema.parse({
  name: "lasting",
  command: [process.execPath, "-e", "setTimeout(() => {}, 600000)"],
  timeoutMs: 600_000,
});

const COUNTING_SCRIPT = 'require("node:fs").appendFileSync(process.argv[1], "x")';

function gateThatCountsIn(countFile: string) {
  const command = [process.execPath, "-e", COUNTING_SCRIPT, countFile];
  return GateSpecSchema.parse({ name: "counting", command, timeoutMs: 60_000 });
}

function roundOf(ref: EffectRef, path: string, gate: GateRequest["gates"][number]): GateRequest {
  const workspace = { stream: ref.stream, path };
  return { ref, workspace, repository: "/nowhere.git", gates: [gate], environment: {} };
}

const same = (one: EffectRef, other: EffectRef) => one.stream === other.stream && one.id === other.id;

/**
 * Waits until the adapter shows the work under way, and fails when the work ended first, as work
 * that was refused does. Nobody waits for the work itself while it lasts: it ends when it is
 * stopped, and how it ends then is of no matter here, so that ending is caught and not left unhandled.
 */
async function underWayOnce(started: Promise<unknown>, shows: () => Promise<boolean>): Promise<void> {
  let over = false;
  const ending = started.then(
    () => {
      over = true;
      throw new Error("The work ended before it was under way.");
    },
    (why: unknown) => {
      over = true;
      throw why;
    },
  );
  ending.catch(() => undefined);
  for (let look = 0; look < LOOKS; look++) {
    if (over) return ending;
    if (await shows()) return;
    await sleep(POLL_MS);
  }
  throw new Error("The work did not get under way in time.");
}

let worlds = 0;

const leftInEachWorld: WorkLeftRunning[] = [];
afterEach(async () => {
  for (const left of leftInEachWorld.splice(0)) await left.endWhatIsStillRunning();
});

describeUnderWay("the runs in processes and the gates as commands, as the cli wires them", () => {
  const dir = join(root, `world-${++worlds}`);
  const path = join(dir, "workspace");
  const left = new WorkLeftRunning(dir);
  leftInEachWorld.push(left);
  const { runtime, gates } = adaptersOverFolder(dir);
  return {
    underWay: underWayOf(runtime, gates),
    async start({ kind, ref }) {
      const workspace = { stream: ref.stream, path };
      if (kind === "run") {
        const started = runtime.start({ ...runRequest({ path }), run: ref, workspace });
        await underWayOnce(started, async () => (await runtime.underWay()).some((each) => same(each, ref)));
        return;
      }
      const started = gates.runRound(roundOf(ref, path, LASTING_GATE));
      await underWayOnce(started, async () => (await gates.underWay()).some((each) => same(each, ref)));
    },
    again() {
      const next = adaptersOverFolder(dir);
      return underWayOf(next.runtime, next.gates);
    },
    async carryOutToItsEnd({ kind, ref }) {
      const next = adaptersOverFolder(dir);
      const countFile = join(dir, `${kind}-${ref.stream}-${ref.id}.count`);
      const carryOutRun = async () => {
        const request = runRequest({ path, environment: { [COUNT_FILE_VARIABLE]: countFile } });
        const run = { ...request, run: ref, workspace: { stream: ref.stream, path } };
        return (await next.runtime.resume(ref)) ?? (await next.runtime.start(run));
      };
      const answer =
        kind === "run"
          ? await carryOutRun()
          : await next.gates.runRound(roundOf(ref, path, gateThatCountsIn(countFile)));
      return { answer, timesRun: readFileSync(countFile, "utf8").length };
    },
    startThatLeavesProcess: (work) => left.startThatLeavesProcess(work),
    killWithNobodyWaiting: (work) => left.killWithNobodyWaiting(work),
    loseStartThatPrintsKey: (work, way) => left.loseStartThatPrintsKey(work, way),
    startProcessOfNoJob: () => left.startProcessOfNoJob(),
    makeImpossibleToEnd: (work) => left.makeImpossibleToEnd(work),
    leaveFromTwoGatesAndProbe: (round) => left.leaveFromTwoGatesAndProbe(round),
    askRoundForOtherGates: (round) => left.askRoundForOtherGates(round),
    leaveUnderNamesOfNoStream: () => left.leaveUnderNamesOfNoStream(),
    hasTemporaryFolder: (run) => left.hasTemporaryFolder(run),
  };
});
