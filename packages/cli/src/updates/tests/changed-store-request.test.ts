import { mintToken } from "@boros/api";
import { oneStep, TEST_PROJECT, testApplication } from "@boros/application/testing";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { CLOCK } from "../../commands/compose.ts";
import { serve } from "../../service/serve.ts";
import { openApisWithoutPort } from "../../testing/api-without-port.ts";
import {
  ASKED_BEFORE,
  ASKED_DURING_TRIAL,
  askFor,
  givenUpOf,
  openChangedStore,
  PREVIOUS_VERSION,
  readStreamsAndClose,
} from "../../testing/changed-store.ts";
import { ENDED_WHEN_TOLD, prepareJudgeOf } from "../../testing/judge-bench.ts";
import { openTrialBench, type TrialBench } from "../../testing/trial-bench.ts";
import type { EndOfServe } from "../served-version.ts";
import { changeOpenTrialOf } from "../update-trial.ts";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "now",
  startOf: async (pid: number) => (pid === process.pid ? "now" : undefined),
}));

const MINUTES_OF_TRIAL_MS = 7 * 60_000;
const REQUESTS = `/v1/projects/${TEST_PROJECT.id}/requests`;
const ORDER = { intent: "Let readers search by author.", stream: ASKED_DURING_TRIAL, steps: oneStep };
const ana = mintToken("ana");

let bench: TrialBench;
afterEach(() => {
  vi.restoreAllMocks();
  bench.remove();
});

it("a request sent during the trial is refused, and the restored store holds all that was asked before", async () => {
  bench = await openTrialBench({ previous: PREVIOUS_VERSION });
  await askFor(ASKED_BEFORE, bench.openStore());
  changeOpenTrialOf(bench.taken, bench.dataDir, (open) => ({ ...open, tablesOfLeft: SCHEMA_VERSION - 1 }));
  const api = openApisWithoutPort();
  const judging = prepareJudgeOf(bench);
  const store = openChangedStore(bench);
  const app = testApplication({ store, clock: CLOCK, startConditions: { borosCommit: bench.taken } });
  const ended = Promise.withResolvers<EndOfServe>();
  const serving = Promise.withResolvers<Awaited<ReturnType<typeof serve>>>();
  const answers: (number | undefined)[] = [];
  const endServing = async () => {
    await (await serving.promise).close();
    store.close();
    ended.resolve(ENDED_WHEN_TOLD);
  };

  await judging.judge({
    startServe: () => {
      void serve(app, bench.dataDir, { tokens: [ana.entry] }, "127.0.0.1:0").then(serving.resolve);
      return {
        pid: process.pid,
        ended: ended.promise,
        tellToEnd: () => {},
        endInTime: () => void endServing(),
      };
    },
    looksFromCheapest: [
      async () => {
        await serving.promise;
        answers.push((await api.ask("POST", REQUESTS, ana.token, ORDER)).status);
        return "Its API is slow.";
      },
    ],
    wait: async () => {
      judging.clock.advance(MINUTES_OF_TRIAL_MS);
    },
  });

  expect(answers).toEqual([503, 503]);
  expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
  expect(await readStreamsAndClose(bench.openStore())).toEqual([ASKED_BEFORE]);
  expect(judging.told.join("")).toContain(
    `${givenUpOf(bench)}, and the store that was put back lacks nothing that was asked, recorded or done in it.`,
  );
});
