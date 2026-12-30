import {
  type Instant,
  InstantSchema,
  isCouldNotRun,
  MS_PER_MINUTE,
  type Policy,
  type StreamId,
} from "@boros/kernel";
import { passOverWaitGivenUp, WaitGivenUp } from "../agent/closing.ts";
import type { DiskReading } from "../installation/disk.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { stoppedOf } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import { saidBy, subjectThatMayWorkAgain } from "../log/troubles.ts";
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
  { project, stop: id }: StoppedQueue,
  change: (
    tx: WorkTransaction,
    stop: QueueStop,
    stopsOfProject: readonly QueueStop[],
  ) => Promise<Partial<QueueStop>>,
): Promise<void> {
  return app.store.transaction(async (tx) => {
    const stopsOfProject = await tx.queueStopsOf(originOfProject(project));
    const stop = stopsOfProject.find((each) => each.id === id && isQueueStopStanding(each));
    if (stop) await tx.replaceQueueStop({ ...stop, ...(await change(tx, stop, stopsOfProject)) });
  });
}

function endStopAndResumeStreams(app: Application, queue: StoppedQueue): Promise<void> {
  return replaceStandingStop(app, queue, async (tx, stop, stopsOfProject) => {
    const resumed = await resumeStreamsParkedByCause(app, tx, stop, stopsOfProject);
    return { ended: { at: app.clock.now(), cursor: await tx.lastCursor(), resumed } };
  });
}

function keepInstantOfRehearsalNotPassed(app: Application, queue: StoppedQueue): Promise<void> {
  return replaceStandingStop(app, queue, async () => ({ lastRehearsalNotPassedAt: app.clock.now() }));
}

async function rehearseTrunkInTurn(app: Application, project: ProjectConfig): Promise<RehearsalInTurn> {
  const turn = await app.rehearsalTurns.take();
  if (turn.status === "held") return { kind: "turn_held" };
  try {
    return await rehearseTrunk(app, project);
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

export async function describeFailureToRecord(recording: Promise<void>): Promise<string[]> {
  try {
    await recording;
    return [];
  } catch (failure) {
    return [`What came of it could not be recorded. ${saidBy(failure)}`];
  }
}

async function rehearseStoppedQueue(app: Application, queue: StoppedQueue): Promise<{ isRecorded: boolean }> {
  const { id } = queue.project;
  const rehearsal = await tryRehearsal(app, queue.project);
  const mayQueueGoOn = rehearsal.kind === "passed" || rehearsal.kind === "nothing_to_rehearse";
  const notEnded = mayQueueGoOn ? await describeFailureToRecord(endStopAndResumeStreams(app, queue)) : [];
  const isStopOver = mayQueueGoOn && notEnded.length === 0;
  const notKept = isStopOver
    ? []
    : await describeFailureToRecord(keepInstantOfRehearsalNotPassed(app, queue));
  app.troubles.tell(
    subjectThatMayWorkAgain(`the rehearsal of the project ${id}`),
    [...describeWhatWentWrong(rehearsal, queue.project), ...notEnded, ...notKept].map(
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

  async findRehearsalDue(disk: DiskReading): Promise<StoppedQueue | undefined> {
    if (this.underWay || disk.kind === "short") return undefined;
    const ahead = await this.app.store.transaction((tx) => readRehearsalsAhead(this.app, tx));
    const now = this.app.clock.now();
    const due = ahead.filter(({ stop, dueAt }) => dueAt <= now && !this.stopsNotRecorded.has(stop));
    return due.sort((one, other) => one.dueAt - other.dueAt)[0];
  }

  startRehearsalOf(queue: StoppedQueue | undefined): void {
    if (!queue || this.app.closing?.hasBegun()) return;
    this.underWay = rehearseStoppedQueue(this.app, queue)
      .then(({ isRecorded }) => {
        // why: a stop whose record cannot be written stays due, and its next rehearsal would follow with no pause; held by "is rehearsed once, and ends no work, when nothing of it can be recorded"
        if (!isRecorded) this.stopsNotRecorded.add(queue.stop);
        this.underWay = undefined;
      })
      .catch(passOverWaitGivenUp);
    this.app.closing?.keepWorkUntilItEnds(this.underWay);
  }
}
