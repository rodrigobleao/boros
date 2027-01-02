import { type LostStartKeptByJob, type LostStartOfWork, takeLostStartFromJob } from "../agent/lost-start.ts";
import type { EffectRef, RunEnding, RunReport } from "../agent/run-contract.ts";
import type { LeftByWork } from "../agent/work.ts";
import { RoundCutShort } from "../gates/gate-runner.ts";
import type { Work } from "../ports.ts";
import { FakeNotifier } from "./fake-notifier.ts";
import { FakeTemporaryFolders } from "./fake-temporary-folders.ts";

type RunInFlight = {
  readonly run: EffectRef;
  readonly ended: Promise<RunEnding>;
  readonly say: (word: RunEnding) => void;
  readonly kill: (gone: Error) => void;
  readonly report: Promise<RunReport | undefined>;
  readonly tellReport: (report: RunReport | undefined) => void;
};

export const nameOfRun = ({ stream, id }: EffectRef) => JSON.stringify([stream, id]);

const LINES_OF_A_RUN_FAR_FROM_A_LARGE_CHANGE = 10;

export function textWrittenByRun({ id }: EffectRef): string {
  const wrote = (_: unknown, line: number) => `${id} wrote the line ${line}\n`;
  return Array.from({ length: LINES_OF_A_RUN_FAR_FROM_A_LARGE_CHANGE }, wrote).join("");
}

export class RunsInFlight {
  readonly temporaryFolders = new FakeTemporaryFolders();
  private readonly flights = new Map<string, RunInFlight>();
  private readonly reports = new Map<string, RunReport>();

  begin(run: EffectRef): RunInFlight {
    const { promise: ended, resolve: say, reject: kill } = Promise.withResolvers<RunEnding>();
    const { promise: report, resolve: tellReport } = Promise.withResolvers<RunReport | undefined>();
    const flight = { run, ended, say, kill, report, tellReport };
    this.flights.set(nameOfRun(run), flight);
    this.temporaryFolders.makeEmptyFor(run);
    return flight;
  }

  takeOut(run: EffectRef): RunInFlight | undefined {
    const flight = this.flights.get(nameOfRun(run));
    this.flights.delete(nameOfRun(run));
    this.temporaryFolders.removeOf(run);
    return flight;
  }

  forgetEnded(flight: RunInFlight): void {
    if (this.flights.get(nameOfRun(flight.run)) === flight) this.takeOut(flight.run);
    flight.tellReport(undefined);
  }

  keepReport({ run, tellReport }: RunInFlight, report: RunReport): void {
    this.reports.set(nameOfRun(run), report);
    tellReport(report);
  }

  async findReport(run: EffectRef): Promise<RunReport | undefined> {
    return (await this.flights.get(nameOfRun(run))?.report) ?? this.reports.get(nameOfRun(run));
  }

  listRuns(): Work[] {
    return [...this.flights.values()].map(({ run }) => ({ kind: "run", ref: run }));
  }
}

export type LeftRunning = {
  readonly work: Work | undefined;
  readonly start: string;
  readonly count: number;
  isRunning: boolean;
  lost?: LostStartKeptByJob;
  whyItCannotBeEnded?: string;
};

const NAMES_OF_NO_STREAM = "a job of no stream";

export function nameOfWork(work: Work | undefined): string {
  return work === undefined ? NAMES_OF_NO_STREAM : `${work.kind} ${work.ref.stream}/${work.ref.id}`;
}

function isSameWork(one: Work, other: Work): boolean {
  return nameOfWork(one) === nameOfWork(other);
}

function refuseStoppedWork(stopped: readonly Work[], work: Work): void {
  const Refusal = work.kind === "gates" ? RoundCutShort : Error;
  if (stopped.some((each) => isSameWork(each, work)))
    throw new Refusal(`The ${work.kind} ${work.ref.id} was stopped and does not start.`);
}

function endUnlessItCannotBeEnded(left: LeftRunning): void {
  if (left.whyItCannotBeEnded === undefined) left.isRunning = false;
}

function tellWhatWasLeft(left: LeftRunning): LeftByWork[] {
  const { work, start, count, isRunning, lost, whyItCannotBeEnded } = left;
  if (isRunning && whyItCannotBeEnded !== undefined) {
    const why = `What ${nameOfWork(work)} left may still be running: ${whyItCannotBeEnded}`;
    return [{ kind: "failed", why }];
  }
  if (isRunning || work === undefined) return [];
  return [
    ...(lost === undefined
      ? []
      : [{ kind: "lost" as const, work, start, lost: takeLostStartFromJob(lost, false) }]),
    ...(count === 0 ? [] : [{ kind: "ended" as const, work, start, count }]),
  ];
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

  loseStart(work: Work, lost: LostStartKeptByJob, count = 0): LeftRunning {
    return Object.assign(this.leave(work, count), { lost });
  }

  loseStartEndedByBoros(work: Work): Error {
    this.loseStart(work, { ending: { kind: "ended_by_boros" } });
    return new Error("The run ended without a report.");
  }

  listLostStarts(run: EffectRef): LostStartOfWork[] {
    const starts = this.leftByWork({ kind: "run", ref: run });
    return starts.flatMap(({ lost }) => (lost ? [takeLostStartFromJob(lost, false)] : []));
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

export class FakeWorkOutside extends FakeNotifier {
  readonly stopped: Work[] = [];
  left: Work[] = [];
  readonly processesLeft = new FakeProcessesLeft();
  private readonly endedForNow = new Set<string>();

  protected startUnlessStopped(work: Work): void {
    refuseStoppedWork(this.stopped, work);
    this.endedForNow.delete(nameOfWork(work));
  }

  protected noteEndedForNow(work: Work, underWay: readonly Work[]): void {
    if (underWay.some((each) => isSameWork(each, work))) this.endedForNow.add(nameOfWork(work));
  }

  wasEndedForNow = async (work: Work) => this.endedForNow.has(nameOfWork(work));
}
