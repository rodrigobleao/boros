import type { Application, WorkTransaction } from "../ports.ts";
import { WaitGivenUp } from "./closing.ts";

export type GiveUpIfPaused = (tx: WorkTransaction) => Promise<void>;

export function giveUpWhen(isHeldByPause: (tx: WorkTransaction) => Promise<boolean>): GiveUpIfPaused {
  return async (tx) => {
    if (await isHeldByPause(tx)) throw new WaitGivenUp();
  };
}

export function giveUpLongWaitsOnPause(app: Application, giveUpIfPaused: GiveUpIfPaused): Application {
  const { runtime, gates, checks, store } = app;
  const waitUnlessPaused = async <Answer>(startWait: () => Promise<Answer>): Promise<Answer> => {
    await store.transaction(giveUpIfPaused);
    const [waited] = await Promise.allSettled([startWait()]);
    await store.transaction(giveUpIfPaused);
    if (waited.status === "rejected") throw waited.reason;
    return waited.value;
  };
  return {
    ...app,
    runtime: {
      resume: (run) => waitUnlessPaused(() => runtime.resume(run)),
      start: (request) => waitUnlessPaused(() => runtime.start(request)),
      listLostStarts: (run) => runtime.listLostStarts(run),
      findKeptSession: (run) => runtime.findKeptSession(run),
    },
    gates: {
      runRound: (request) => waitUnlessPaused(() => gates.runRound(request)),
      evidenceOfFailedGate: (request) => waitUnlessPaused(() => gates.evidenceOfFailedGate(request)),
      forgetRound: (ref) => gates.forgetRound(ref),
    },
    checks: {
      judge: (...asked) => waitUnlessPaused(() => checks.judge(...asked)),
      judgeTrunk: (...asked) => waitUnlessPaused(() => checks.judgeTrunk(...asked)),
      readJobsOfCommit: (project, commit) => waitUnlessPaused(() => checks.readJobsOfCommit(project, commit)),
      listScheduledChecks: (project, asked) => checks.listScheduledChecks(project, asked),
    },
  };
}
