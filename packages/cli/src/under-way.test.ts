import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type EffectRef, GateSpecSchema } from "@boros/application";
import { describeUnderWay, runRequest } from "@boros/application/testing";
import { CommandGates } from "@boros/gates-command";
import { nodeJob } from "@boros/jobs";
import { ProcessRuntime } from "@boros/runtime-process";
import { afterAll, vi } from "vitest";
import { underWayOf } from "./compose.ts";

// Every case starts processes and waits for them to end.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-under-way-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUNNER = fileURLToPath(new URL("./testing/lasting-runner.ts", import.meta.url));
const POLL_MS = 50;
/** Enough looks for a cold start of Node, many times over. */
const LOOKS = 400;

/** A gate that goes on longer than any test waits for it. */
const LASTING_GATE = GateSpecSchema.parse({
  name: "lasting",
  command: [process.execPath, "-e", "setTimeout(() => {}, 600000)"],
  timeoutMs: 600_000,
});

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

describeUnderWay("the runs in processes and the gates as commands, as the cli wires them", () => {
  const dir = join(root, `world-${++worlds}`);
  const path = join(dir, "workspace");
  mkdirSync(path, { recursive: true });
  // A new instance over the same folders is what a boros that starts again is.
  const newRuntime = () => new ProcessRuntime(join(dir, "runs"), (run) => nodeJob(RUNNER, [run]), POLL_MS);
  const newGates = () => new CommandGates(join(dir, "evidence"), { slowestPollMs: POLL_MS });
  const runtime = newRuntime();
  const gates = newGates();
  return {
    underWay: underWayOf(runtime, gates),
    async start({ kind, ref }) {
      const workspace = { stream: ref.stream, path };
      if (kind === "run") {
        const started = runtime.start({ ...runRequest({ path }), run: ref, workspace });
        await underWayOnce(started, async () => (await runtime.underWay()).some((each) => same(each, ref)));
        return;
      }
      const started = gates.runRound({
        ref,
        workspace,
        repository: "/nowhere.git",
        gates: [LASTING_GATE],
        environment: {},
      });
      await underWayOnce(started, async () => (await gates.underWay()).some((each) => same(each, ref)));
    },
    again: () => underWayOf(newRuntime(), newGates()),
  };
});
