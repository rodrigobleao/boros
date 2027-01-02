import type { Application, Awaitable } from "../ports.ts";

export type IsWaitGivenUp = () => Awaitable<boolean>;

export class WaitGivenUp extends Error {}

export class WorkDropped extends WaitGivenUp {}

export class Closing {
  private begun = false;
  private readonly waitsToGiveUp = new Set<() => void>();
  private readonly workUnderWay = new Set<Promise<void>>();

  readonly hasBegun = (): boolean => this.begun;

  beginClosing(): void {
    this.begun = true;
    for (const giveUpWait of this.waitsToGiveUp) giveUpWait();
  }

  async waitUntilClosing<Answer>(startWait: () => Promise<Answer>): Promise<Answer> {
    if (this.begun) throw new WaitGivenUp();
    const { promise: givenUp, reject } = Promise.withResolvers<never>();
    const giveUpWait = () => reject(new WaitGivenUp());
    this.waitsToGiveUp.add(giveUpWait);
    try {
      return await Promise.race([startWait(), givenUp]).finally(() => this.waitsToGiveUp.delete(giveUpWait));
    } catch (failure) {
      // why: a round that is cut short because its wait was given up may say so first, and is no failure of the work; held by "starts no other gate of the round, and the next one runs the gates that are left"
      throw this.begun ? new WaitGivenUp() : failure;
    }
  }

  keepWorkUntilItEnds(work: Promise<void>): void {
    this.workUnderWay.add(work);
    const forgetWork = () => this.workUnderWay.delete(work);
    void work.then(forgetWork, forgetWork);
  }

  async listFailuresOnceWorkEnded(): Promise<unknown[]> {
    const endings = await Promise.allSettled(this.workUnderWay);
    return endings.flatMap((ending) => (ending.status === "rejected" ? [ending.reason] : []));
  }
}

export function passOverWaitGivenUp(failure: unknown): void {
  if (!(failure instanceof WaitGivenUp)) throw failure;
}

export function giveUpLongWaitsOnClosing(app: Application, closing: Closing): Application {
  const { runtime, gates, checks } = app;
  const { hasBegun: isGivenUp } = closing;
  const isGivenUpHereOr =
    (isGivenUpByCaller: IsWaitGivenUp = isGivenUp): IsWaitGivenUp =>
    async () =>
      isGivenUp() || isGivenUpByCaller();
  return {
    ...app,
    closing,
    runtime: {
      resume: (run) => closing.waitUntilClosing(() => runtime.resume(run)),
      start: (request) => closing.waitUntilClosing(() => runtime.start(request)),
      listLostStarts: (run) => runtime.listLostStarts(run),
      findKeptSession: (run) => runtime.findKeptSession(run),
    },
    gates: {
      runRound: (request, isGivenUpByCaller) =>
        closing.waitUntilClosing(() => gates.runRound(request, isGivenUpHereOr(isGivenUpByCaller))),
      evidenceOfFailedGate: (request, isGivenUpByCaller) =>
        closing.waitUntilClosing(() =>
          gates.evidenceOfFailedGate(request, isGivenUpHereOr(isGivenUpByCaller)),
        ),
      forgetRound: (ref) => gates.forgetRound(ref),
    },
    checks: {
      judge: (project, commit, _isGivenUp, hearAnsweredLook, findStuckJobs) =>
        closing.waitUntilClosing(() =>
          checks.judge(project, commit, isGivenUp, hearAnsweredLook, findStuckJobs),
        ),
      judgeTrunk: (project, commit, _isGivenUp, hearAnsweredLook) =>
        closing.waitUntilClosing(() => checks.judgeTrunk(project, commit, isGivenUp, hearAnsweredLook)),
      readJobsOfCommit: (project, commit) =>
        closing.waitUntilClosing(() => checks.readJobsOfCommit(project, commit)),
    },
  };
}
