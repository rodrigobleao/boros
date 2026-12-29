import type { RunEnding } from "../agent/run-contract.ts";
import type { LeftByWork } from "../agent/work.ts";
import { RoundCutShort } from "../gates/gate-runner.ts";
import type { Work } from "../ports.ts";

export type WaysToEndRun = {
  readonly say: (word: RunEnding) => void;
  readonly kill: (gone: Error) => void;
};

export type LeftRunning = {
  readonly work: Work | undefined;
  readonly start: string;
  readonly count: number;
  isRunning: boolean;
  whyItCannotBeEnded?: string;
};

const NAMES_OF_NO_STREAM = "a job of no stream";

function nameOfWork(work: Work | undefined): string {
  return work === undefined ? NAMES_OF_NO_STREAM : `${work.kind} ${work.ref.stream}/${work.ref.id}`;
}

export function refuseStoppedWork(stopped: readonly Work[], work: Work): void {
  const Refusal = work.kind === "gates" ? RoundCutShort : Error;
  if (stopped.some((each) => nameOfWork(each) === nameOfWork(work)))
    throw new Refusal(`The ${work.kind} ${work.ref.id} was stopped and does not start.`);
}

function endUnlessItCannotBeEnded(left: LeftRunning): void {
  if (left.whyItCannotBeEnded === undefined) left.isRunning = false;
}

function tellWhatWasLeft({ work, start, count, isRunning, whyItCannotBeEnded }: LeftRunning): LeftByWork[] {
  if (isRunning && whyItCannotBeEnded !== undefined) {
    const why = `What ${nameOfWork(work)} left may still be running: ${whyItCannotBeEnded}`;
    return [{ kind: "failed", why }];
  }
  return isRunning || work === undefined ? [] : [{ kind: "ended", work, start, count }];
}

export class FakeProcessesLeft {
  private left: LeftRunning[] = [];
  private starts = 0;

  leave(work: Work | undefined, count = 1): LeftRunning {
    this.starts += 1;
    const left = { work, count, start: `start ${this.starts} of ${nameOfWork(work)}`, isRunning: true };
    this.left.push(left);
    return left;
  }

  private leftByWork(work: Work): LeftRunning[] {
    return this.left.filter((each) => nameOfWork(each.work) === nameOfWork(work));
  }

  endAfterWork(work: Work): void {
    this.leftByWork(work).forEach(endUnlessItCannotBeEnded);
  }

  endAfterAllWorkBut(underWay: readonly Work[]): LeftByWork[] {
    const live = new Set(underWay.map(nameOfWork));
    this.left.filter((each) => !live.has(nameOfWork(each.work))).forEach(endUnlessItCannotBeEnded);
    return this.left.flatMap(tellWhatWasLeft);
  }

  tellAfterWork(work: Work): LeftByWork[] {
    return this.leftByWork(work).flatMap(tellWhatWasLeft);
  }

  forgetWork(work: Work): void {
    const forgotten = this.leftByWork(work);
    this.left = this.left.filter((each) => !forgotten.includes(each));
  }
}
