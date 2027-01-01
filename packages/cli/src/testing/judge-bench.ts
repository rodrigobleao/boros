import { handClock } from "@boros/application/testing";
import { RUNTIME_OF_THIS_BOROS } from "../updates/self-updates.ts";
import type { EndOfServe } from "../updates/served-version.ts";
import { type JudgeOfVersion, serveUnderJudgement } from "../updates/trial-judgement.ts";
import type { TrialOfUpdate } from "../updates/update-trial.ts";
import { goBackFromTrial } from "../updates/way-back-from-trial.ts";
import type { TrialBench } from "./trial-bench.ts";

export const ENDED_WHEN_TOLD: EndOfServe = {
  exitCode: 0,
  how: "it ended with exit code 0",
  lastPrinted: "closed",
};

export type JudgeBench = {
  readonly clock: ReturnType<typeof handClock>;
  readonly wrong: { pass: string | undefined; api: string | undefined; doctor: string | undefined };
  readonly told: string[];
  readonly looked: string[];
  readonly waits: number[];
  readonly startsCounted: (number | undefined)[];
  readonly calls: string[];
  onWait: () => void;
  onLook: () => void;
  end(end: EndOfServe): void;
  tellToEnd(): void;
  judge(parts?: Partial<JudgeOfVersion>): Promise<number>;
};

export function prepareJudgeOf(bench: TrialBench): JudgeBench {
  const clock = handClock();
  let signal = new AbortController();
  const runtime = { ...RUNTIME_OF_THIS_BOROS, folder: bench.folder };
  let served = Promise.withResolvers<EndOfServe>();
  const lookAt = (name: "pass" | "api" | "doctor") => async () => {
    judging.looked.push(name);
    judging.onLook();
    return judging.wrong[name];
  };
  const endWhenTold = (call: string) => () => {
    judging.calls.push(call);
    served.resolve(ENDED_WHEN_TOLD);
  };
  const usual: Omit<JudgeOfVersion, "toldToEnd"> = {
    dataDir: bench.dataDir,
    folder: bench.folder,
    clock,
    looksFromCheapest: [lookAt("pass"), lookAt("api"), lookAt("doctor")],
    wait: async (ms, stop) => {
      stop.throwIfAborted();
      judging.waits.push(ms);
      clock.advance(ms);
      judging.onWait();
    },
    startServe: () => {
      served = Promise.withResolvers();
      judging.calls.push("started");
      judging.startsCounted.push(bench.trial()?.timesStarted);
      return {
        pid: 4_000_001,
        ended: served.promise,
        tellToEnd: endWhenTold("told to end"),
        endInTime: endWhenTold("ended in time"),
      };
    },
    goBack: (trial: TrialOfUpdate, why, endVersionServed) => {
      judging.calls.push("went back");
      const installation = { clock, given: bench.given, runtime, openStore: bench.openStore };
      return goBackFromTrial(installation, trial, why, endVersionServed);
    },
    say: (line) => {
      judging.told.push(line);
    },
  };
  const judging: JudgeBench = {
    clock,
    wrong: { pass: undefined, api: undefined, doctor: undefined },
    told: [],
    looked: [],
    waits: [],
    startsCounted: [],
    calls: [],
    onWait: () => {},
    onLook: () => {},
    end: (end) => served.resolve(end),
    tellToEnd: () => signal.abort(),
    judge: async (parts = {}) => {
      const exitCode = await serveUnderJudgement({ ...usual, toldToEnd: signal.signal, ...parts });
      signal = new AbortController();
      return exitCode;
    },
  };
  return judging;
}
