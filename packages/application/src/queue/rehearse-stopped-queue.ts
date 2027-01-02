import {
  type Instant,
  InstantSchema,
  isCouldNotRun,
  MS_PER_MINUTE,
  type Policy,
  type StreamId,
} from "@boros/kernel";
import { passOverWaitGivenUp, WaitGivenUp } from "../agent/closing.ts";
import { type GiveUpIfPaused, giveUpLongWaitsOnPause, giveUpWhen } from "../agent/waits-under-pause.ts";
import type { GateRunner } from "../gates/gate-runner.ts";
import type { DiskReading } from "../installation/disk.ts";
import { runRoundOnThisMachine } from "../installation/run-round-on-this-machine.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { stoppedOf } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import { describeFailureToRecord, saidBy, subjectThatMayWorkAgain } from "../log/troubles.ts";
import { hasPauseComeSince, type IdsOfPauses, readIdsOfPauses } from "../orders/pauses-of-project.ts";
import { mayRehearsalStartUnderOrders } from "../orders/streams-held-by-orders.ts";
import type { Application, StoredEvent, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { hasFailedAgainSinceTakenUp, isFailureOfStop, nameTakingUp } from "./cause-of-queue-stop.ts";
import { isQueueStopStanding, type QueueStop } from "./queue-stop.ts";
import { type Rehearsal, rehearseTrunk } from "./rehearsal.ts";
import { findingOfRehearsal } from "./rehearsal-finding.ts";

type RehearsalAhead = {
  readonly project: ProjectConfig;
  readonly stop: QueueStop["id"];
  readonly dueAt: Instant;
};

type StoppedQueue = Pick<RehearsalAhead, "project" | "stop">;

type QueueDue = StoppedQueue & { readonly pausesKnown: IdsOfPauses };

type QueueUnderRehearsal = StoppedQueue & { readonly giveUpIfPaused: GiveUpIfPaused };

type RehearsalInTurn = Rehearsal | { readonly kind: "turn_held" };

type TriedRehearsal = RehearsalInTurn | { readonly kind: "threw"; readonly said: string };

function rehearsalDueAt({ since, lastRehearsalNotPassedAt }: QueueStop, { revisit }: Policy): Instant {
  return InstantSchema.parse((lastRehearsalNotPassedAt ?? since) + revisit.afterMinutes * MS_PER_MINUTE);
}

export async function readRehearsalsAhead(
  { projects, policy }: Pick<Application, "projects" | "policy">,
  tx: Pick<WorkTransaction, "queueStopsOf" | "ordersToHoldBackOf" | "openStreams" | "eventsOf">,
): Promise<RehearsalAhead[]> {
  const ahead: RehearsalAhead[] = [];
  for (const project of projects.all()) {
    const origin = originOfProject(project);
    for (const stop of (await tx.queueStopsOf(origin)).filter(isQueueStopStanding)) {
      if (!(await mayRehearsalStartUnderOrders(tx, origin, policy))) continue;
      ahead.push({ project, stop: stop.id, dueAt: rehearsalDueAt(stop, policy) });
    }
  }
  return ahead;
}

function findFailureThatParked(history: readonly StoredEvent[]): StoredEvent | undefined {
  if (stoppedOf(history)?.reason !== "could_not_run") return undefined;
  return history.findLast(({ body }) => isCouldNotRun(body));
}

async function resumeStreamsParkedByCause(
  app: Application,
  tx: WorkTransaction,
  stop: QueueStop,
  stopsOfProject: readonly QueueStop[],
): Promise<StreamId[]> {
  const { organization, project } = stop;
  const open = await tx.openStreams();
  const resumed: StreamId[] = [];
  for (const stream of await tx.streamsOf({ organization, project })) {
    if (!open.includes(stream)) continue;
    const { history } = await logOf(tx, stream);
    const failure = findFailureThatParked(history);
    if (!failure || !isFailureOfStop(failure, stop)) continue;
    // why: the trunk passes and this stream does not, so the cause is in its work; held by "is not taken up again by the next passing rehearsal when it stopped for the same cause with no progress since"
    if (hasFailedAgainSinceTakenUp(app.ids, history, failure, stopsOfProject)) continue;
    const meta = {
      ...systemCommandMeta(app, { organization, project }),
      id: nameTakingUp(app.ids, stop, stream),
    };
    const { kind } = await handleCommand(app, tx, meta, stream, { type: "ResumeStream" });
    if (kind === "accepted") resumed.push(stream);
  }
  return resumed;
}

function replaceStandingStop(
  app: Application,
  { project, stop: id, giveUpIfPaused }: QueueUnderRehearsal,
  change: (
    tx: WorkTransaction,
    stop: QueueStop,
    stopsOfProject: readonly QueueStop[],
  ) => Promise<Partial<QueueStop>>,
): Promise<void> {
  return app.store.transaction(async (tx) => {
    await giveUpIfPaused(tx);
    const stopsOfProject = await tx.queueStopsOf(originOfProject(project));
    const stop = stopsOfProject.find((each) => each.id === id && isQueueStopStanding(each));
    if (stop) await tx.replaceQueueStop({ ...stop, ...(await change(tx, stop, stopsOfProject)) });
  });
}

function endStopAndResumeStreams(app: Application, queue: QueueUnderRehearsal): Promise<void> {
  return replaceStandingStop(app, queue, async (tx, stop, stopsOfProject) => {
    const resumed = await resumeStreamsParkedByCause(app, tx, stop, stopsOfProject);
    return { ended: { at: app.clock.now(), cursor: await tx.lastCursor(), resumed } };
  });
}

function keepInstantOfRehearsalNotPassed(app: Application, queue: QueueUnderRehearsal): Promise<void> {
  return replaceStandingStop(app, queue, async () => ({ lastRehearsalNotPassedAt: app.clock.now() }));
}

function noteRoundsOutOfTime(app: Application): GateRunner {
  return {
    runRound: (request) => runRoundOnThisMachine(app, request),
    evidenceOfFailedGate: (request) => app.gates.evidenceOfFailedGate(request),
    forgetRound: (ref) => app.gates.forgetRound(ref),
  };
}

async function rehearseTrunkInTurn(app: Application, project: ProjectConfig): Promise<RehearsalInTurn> {
  const turn = await app.rehearsalTurns.take();
  if (turn.status === "held") return { kind: "turn_held" };
  try {
    return await rehearseTrunk({ ...app, gates: noteRoundsOutOfTime(app) }, project);
  } finally {
    turn.release();
  }
}

function describeWhatWentWrong(rehearsal: TriedRehearsal, project: ProjectConfig): string[] {
  if (rehearsal.kind === "threw") return [rehearsal.said];
  if (rehearsal.kind === "turn_held") return [];
  const { status, seen } = findingOfRehearsal(rehearsal, project);
  return status === "warn" || status === "wrong" ? [seen] : [];
}

async function tryRehearsal(app: Application, project: ProjectConfig): Promise<TriedRehearsal> {
  try {
    return await rehearseTrunkInTurn(app, project);
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return { kind: "threw", said: saidBy(failure) };
  }
}

async function describeFailureUnlessGivenUp(recording: Promise<void>): Promise<string[]> {
  const [recorded] = await Promise.allSettled([recording]);
  if (recorded.status === "rejected" && recorded.reason instanceof WaitGivenUp) throw recorded.reason;
  return describeFailureToRecord(recording);
}

async function rehearseStoppedQueue(app: Application, due: QueueDue): Promise<{ isRecorded: boolean }> {
  const { project, stop, pausesKnown } = due;
  const { id } = project;
  const origin = originOfProject(project);
  const giveUpIfPaused = giveUpWhen((tx) => hasPauseComeSince(tx, origin, pausesKnown));
  const queue = { project, stop, giveUpIfPaused };
  const rehearsal = await tryRehearsal(giveUpLongWaitsOnPause(app, giveUpIfPaused), project);
  const mayQueueGoOn = rehearsal.kind === "passed" || rehearsal.kind === "nothing_to_rehearse";
  const notEnded = mayQueueGoOn
    ? await describeFailureUnlessGivenUp(endStopAndResumeStreams(app, queue))
    : [];
  const isStopOver = mayQueueGoOn && notEnded.length === 0;
  const notKept = isStopOver
    ? []
    : await describeFailureUnlessGivenUp(keepInstantOfRehearsalNotPassed(app, queue));
  app.troubles.tell(
    subjectThatMayWorkAgain(`the rehearsal of the project ${id}`),
    [...describeWhatWentWrong(rehearsal, project), ...notEnded, ...notKept].map(
      (words) => `The queue of the project ${id} was stopped, so its trunk was to be rehearsed. ${words}`,
    ),
  );
  return { isRecorded: notKept.length === 0 };
}

export class RehearsalsBesideWork {
  private readonly app: Application;
  private underWay: Promise<void> | undefined;
  private readonly stopsNotRecorded = new Set<QueueStop["id"]>();

  constructor(app: Application) {
    this.app = app;
  }

  listUnderWay(): readonly Promise<void>[] {
    return this.underWay ? [this.underWay] : [];
  }

  async findRehearsalDue(disk: DiskReading): Promise<QueueDue | undefined> {
    if (this.underWay || disk.kind === "short") return undefined;
    return this.app.store.transaction(async (tx) => {
      const ahead = await readRehearsalsAhead(this.app, tx);
      const now = this.app.clock.now();
      const due = ahead.filter(({ stop, dueAt }) => dueAt <= now && !this.stopsNotRecorded.has(stop));
      const [first] = due.sort((one, other) => one.dueAt - other.dueAt);
      return first && { ...first, pausesKnown: await readIdsOfPauses(tx, originOfProject(first.project)) };
    });
  }

  startRehearsalOf(queue: QueueDue | undefined): void {
    if (!queue || this.app.closing?.hasBegun()) return;
    this.underWay = rehearseStoppedQueue(this.app, queue)
      .then(({ isRecorded }) => {
        // why: a stop whose record cannot be written stays due, and its next rehearsal would follow with no pause; held by "is rehearsed once, and ends no work, when nothing of it can be recorded"
        if (!isRecorded) this.stopsNotRecorded.add(queue.stop);
      })
      .catch(passOverWaitGivenUp)
      .finally(() => {
        this.underWay = undefined;
      });
    this.app.closing?.keepWorkUntilItEnds(this.underWay);
  }
}
