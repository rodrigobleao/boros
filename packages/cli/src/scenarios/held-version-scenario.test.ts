import { once } from "node:events";
import { createServer } from "node:net";
import { mintToken } from "@boros/api";
import {
  oneStep,
  statusOf,
  stream,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "@boros/application/testing";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CLOCK } from "../commands/compose.ts";
import { waitUnlessStopped } from "../commands/serve-on-trial.ts";
import { type Serving, serve } from "../service/serve.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import { type JudgeBench, prepareJudgeOf } from "../testing/judge-bench.ts";
import { openTrialBench, type TrialBench } from "../testing/trial-bench.ts";
import { type LookAtVersion, looksFromCheapest } from "../updates/looks-at-version.ts";
import { RUNTIME_OF_THIS_BOROS } from "../updates/self-updates.ts";
import type { EndOfServe, ServedVersion } from "../updates/served-version.ts";
import { replaceTrialOfUpdate } from "../updates/update-trial.ts";

vi.setConfig({ testTimeout: 60_000 });

const LOOK_AGAIN_MS = 10;
const ana = mintToken("ana");
const ENDED: EndOfServe = { exitCode: 0, how: "it ended with exit code 0", lastPrinted: "" };

let bench: TrialBench;
let judging: JudgeBench;
let store: ReturnType<TrialBench["openStore"]>;
let app: TestApplication;
let listen: string;
let serving: Promise<Serving> | undefined;
beforeEach(async () => {
  bench = await openTrialBench();
  const trial = bench.trial();
  if (trial === undefined) throw new Error("The bench opened no trial.");
  replaceTrialOfUpdate(bench.dataDir, { ...trial, tablesOfLeft: SCHEMA_VERSION - 1 });
  judging = prepareJudgeOf(bench);
  store = bench.openStore();
  app = testApplication({ store, clock: CLOCK, startConditions: { borosCommit: bench.taken } });
  listen = await findFreeAddress();
});
afterEach(async () => {
  await (await serving)?.close();
  serving = undefined;
  store.close();
  bench.remove();
});

async function findFreeAddress(): Promise<string> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  return `127.0.0.1:${address.port}`;
}

async function orderWork(): Promise<number> {
  const answer = await fetch(`http://${listen}/v1/projects/${TEST_PROJECT.id}/requests`, {
    method: "POST",
    headers: { authorization: `Bearer ${ana.token}`, "content-type": "application/json" },
    body: JSON.stringify({ intent: "Sell books.", stream, steps: oneStep }),
  });
  await answer.body?.cancel();
  return answer.status;
}

function serveInThisProcess(ended: Promise<EndOfServe>): ServedVersion {
  serving = serve(app, bench.dataDir, { tokens: [ana.entry] }, listen);
  return { pid: process.pid, ended, tellToEnd: () => {}, endInTime: () => {} };
}

it("a held version proves itself to the looks of its judge, refuses an order until then and takes it after", async () => {
  const end = Promise.withResolvers<EndOfServe>();
  const statusesBeforeProof: number[] = [];
  const orderBeforeProof: LookAtVersion = async () => {
    statusesBeforeProof.push(await orderWork());
    return undefined;
  };
  const runtime = { ...RUNTIME_OF_THIS_BOROS, folder: bench.folder };
  const looks = looksFromCheapest({
    dataDir: bench.dataDir,
    runtime,
    flags: [],
    healthUrl: `http://${listen}/healthz`,
  });

  const judged = judging.judge({
    startServe: () => serveInThisProcess(end.promise),
    looksFromCheapest: [...looks, orderBeforeProof],
    wait: async (_ms, stop) => {
      await serving;
      await waitUnlessStopped(LOOK_AGAIN_MS, stop);
    },
  });
  await waitOnTheClockUntil(() => bench.trial() === undefined);
  expect(statusesBeforeProof).toEqual([503]);
  expect(await store.transaction((tx) => tx.streams())).toEqual([]);

  await waitOnTheClockUntil(async () => (await orderWork()) === 202);
  await waitOnTheClockUntil(async () => (await statusOf(app, stream)).status === "merged");
  end.resolve(ENDED);

  expect(await judged).toBe(0);
  expect(judging.told).toEqual([]);
  expect(bench.commits()).toMatchObject({ runtime: bench.taken, previous: bench.left });
});
