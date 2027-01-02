import { hasPauseReachedProject, type IdsOfPauses, readIdsOfPauses } from "../orders/pauses-of-project.ts";
import type { AgentRuntime, Application, Origin, WorkTransaction } from "../ports.ts";
import { type Closing, WaitGivenUp } from "./closing.ts";

type AskStoreAboutPause = (tx: WorkTransaction) => Promise<boolean>;

export type GiveUpIfPaused = (tx: WorkTransaction) => Promise<void>;

export type WaitsGivenUp = {
  readonly closing?: Closing;
  readonly giveUpIfPaused?: GiveUpIfPaused;
};

export type PauseOverWork = {
  readonly forbidsStart: AskStoreAboutPause;
  readonly giveUpIfPaused: GiveUpIfPaused;
};

const NOT_STARTED_UNDER_PAUSE = "An order to pause stands, so nothing is started for it.";

export function watchForPause(
  { origin, known }: { readonly origin: Origin; readonly known: IdsOfPauses },
  holdsAnswer?: AskStoreAboutPause,
): PauseOverWork {
  const forbidsStart: AskStoreAboutPause = (tx) => hasPauseReachedProject(tx, origin, known);
  const isHeldByPause = holdsAnswer ?? forbidsStart;
  return {
    forbidsStart,
    giveUpIfPaused: async (tx) => {
      if (await isHeldByPause(tx)) throw new WaitGivenUp();
    },
  };
}

function waitsUnderPause(
  { store }: Pick<Application, "store">,
  { forbidsStart, giveUpIfPaused }: PauseOverWork,
) {
  const takeAnswerUnlessPaused = async <Answer>(startWait: () => Promise<Answer>): Promise<Answer> => {
    const [waited] = await Promise.allSettled([startWait()]);
    await store.transaction(giveUpIfPaused);
    if (waited.status === "rejected") throw waited.reason;
    return waited.value;
  };
  const waitUnlessPaused = async <Answer>(startWait: () => Promise<Answer>): Promise<Answer> => {
    await store.transaction(giveUpIfPaused);
    return takeAnswerUnlessPaused(startWait);
  };
  const isStartForbidden = () => store.transaction(forbidsStart);
  const startUnlessPaused = <Answer>(start: () => Promise<Answer>): Promise<Answer> =>
    waitUnlessPaused(async () => {
      // why: a stream that was told to stop is still answered under a pause, and its last word needs no session; held by "starts nothing for the last word of a stream that is told to stop, though nobody stopped its work yet"
      if (await isStartForbidden()) throw new Error(NOT_STARTED_UNDER_PAUSE);
      return start();
    });
  return { takeAnswerUnlessPaused, waitUnlessPaused, startUnlessPaused, isStartForbidden };
}

export type RuntimeOfReadings = Pick<AgentRuntime, "resume" | "start">;

export async function giveUpReadingsOnPause(
  app: Pick<Application, "store"> & { readonly runtime: RuntimeOfReadings },
  origin: Origin,
): Promise<RuntimeOfReadings> {
  const { runtime, store } = app;
  const known = await store.transaction((tx) => readIdsOfPauses(tx, origin));
  const { waitUnlessPaused, startUnlessPaused } = waitsUnderPause(app, watchForPause({ origin, known }));
  return {
    resume: (run) => waitUnlessPaused(() => runtime.resume(run)),
    start: (request) => startUnlessPaused(() => runtime.start(request)),
  };
}

export function giveUpLongWaitsOnPause(app: Application, pause: PauseOverWork): Application {
  const { runtime, gates, checks } = app;
  const { takeAnswerUnlessPaused, waitUnlessPaused, startUnlessPaused, isStartForbidden } = waitsUnderPause(
    app,
    pause,
  );
  return {
    ...app,
    giveUpIfPaused: pause.giveUpIfPaused,
    runtime: {
      resume: (run) => waitUnlessPaused(() => runtime.resume(run)),
      // why: whether a pause stands is asked in the transaction that records that the agent begins, and a question asked here again could be answered yes after that record; held by "lets no session, round or question at the remote begin, records no answer of one, and costs nothing once lifted: transaction %i"
      start: (request) => takeAnswerUnlessPaused(() => runtime.start(request)),
      listLostStarts: (run) => runtime.listLostStarts(run),
      findKeptSession: (run) => runtime.findKeptSession(run),
    },
    gates: {
      runRound: (request) => startUnlessPaused(() => gates.runRound(request, isStartForbidden)),
      evidenceOfFailedGate: (request) =>
        startUnlessPaused(() => gates.evidenceOfFailedGate(request, isStartForbidden)),
      forgetRound: (ref) => gates.forgetRound(ref),
    },
    checks: {
      judge: (...asked) => waitUnlessPaused(() => checks.judge(...asked)),
      judgeTrunk: (...asked) => waitUnlessPaused(() => checks.judgeTrunk(...asked)),
      readJobsOfCommit: (project, commit) => waitUnlessPaused(() => checks.readJobsOfCommit(project, commit)),
    },
  };
}
