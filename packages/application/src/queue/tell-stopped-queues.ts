import { type Instant, InstantSchema, MS_PER_MINUTE, type Policy } from "@boros/kernel";
import type { OpenTrouble } from "../log/open-troubles.ts";
import { saidBy, subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { writeInstantAsDate } from "../shared/text.ts";
import { isQueueStopStanding, type QueueStop } from "./queue-stop.ts";
import { writeNoticeOfQueueStop } from "./queue-stop-notice.ts";
import { describeFailureToRecord } from "./rehearse-stopped-queue.ts";

type QueueOfProject = { readonly project: ProjectConfig; readonly stop: QueueStop | undefined };

type StopToTell = { readonly project: ProjectConfig; readonly stop: QueueStop; readonly dueAt: Instant };

type KeptOfNotice = Pick<QueueStop, "ownerToldAt"> | Pick<QueueStop, "lastNoticeNotTakenAt">;

async function readQueuesOfProjects(
  { projects }: Pick<Application, "projects">,
  tx: Pick<WorkTransaction, "queueStopsOf">,
): Promise<QueueOfProject[]> {
  const queues: QueueOfProject[] = [];
  for (const project of projects.all()) {
    const stops = await tx.queueStopsOf(originOfProject(project));
    queues.push({ project, stop: stops.find(isQueueStopStanding) });
  }
  return queues;
}

export function listStandingQueueStops(app: Pick<Application, "store" | "projects">): Promise<QueueStop[]> {
  return app.store.transaction(async (tx) => {
    const queues = await readQueuesOfProjects(app, tx);
    return queues.flatMap(({ stop }) => stop ?? []);
  });
}

function noticeDueAt({ since, lastNoticeNotTakenAt }: QueueStop, { revisit }: Policy): Instant {
  if (lastNoticeNotTakenAt === undefined) return since;
  return InstantSchema.parse(lastNoticeNotTakenAt + revisit.afterMinutes * MS_PER_MINUTE);
}

function listStopsToTell(queues: readonly QueueOfProject[], policy: Policy): StopToTell[] {
  return queues.flatMap(({ project, stop }) =>
    project.notices && stop && stop.ownerToldAt === undefined
      ? [{ project, stop, dueAt: noticeDueAt(stop, policy) }]
      : [],
  );
}

export async function readNoticesOfStopsAhead(
  app: Pick<Application, "projects" | "policy">,
  tx: Pick<WorkTransaction, "queueStopsOf">,
): Promise<Instant[]> {
  return listStopsToTell(await readQueuesOfProjects(app, tx), app.policy).map(({ dueAt }) => dueAt);
}

function nameTroubleOfQueue({ id }: Pick<ProjectConfig, "id">): string {
  return `the queue of the project ${id}`;
}

export function leaveOutTroublesOfStops(
  troubles: readonly OpenTrouble[],
  stops: readonly QueueStop[],
): OpenTrouble[] {
  const subjectsOfStops = new Set(stops.map(({ project }) => nameTroubleOfQueue({ id: project })));
  return troubles.filter(({ about }) => !subjectsOfStops.has(about));
}

function nameTroubleOfNotice(project: ProjectConfig): string {
  return `the notice of ${nameTroubleOfQueue(project)}`;
}

function describeStandingStop({ project, gate, since }: QueueStop): string {
  return `The queue of the project ${project} has been stopped since ${writeInstantAsDate(since)}: the command ${gate} could not run for two streams in a row. What needs it waits, and goes on by itself when a rehearsal of the trunk passes.`;
}

function tellStopsAsTroubles({ troubles }: Application, queues: readonly QueueOfProject[]): void {
  for (const { project, stop } of queues) {
    troubles.tell(
      subjectThatMayWorkAgain(nameTroubleOfQueue(project)),
      stop ? [describeStandingStop(stop)] : [],
    );
    if (!stop) troubles.tell(subjectThatMayWorkAgain(nameTroubleOfNotice(project)), []);
  }
}

async function sendNoticeOfStop(app: Application, { project, stop }: StopToTell): Promise<string[]> {
  try {
    const notice = await app.store.transaction((tx) => writeNoticeOfQueueStop(tx, stop));
    await app.notifier.announce(project, notice);
    return [];
  } catch (failure) {
    return [
      `The notice was not taken, and is sent again at the pace of the rehearsals while the stop stands. ${saidBy(failure)}`,
    ];
  }
}

function keepInRecordOfStop(
  app: Application,
  { project, stop: { id } }: StopToTell,
  kept: KeptOfNotice,
): Promise<void> {
  return app.store.transaction(async (tx) => {
    const stopsOfProject = await tx.queueStopsOf(originOfProject(project));
    for (const stop of stopsOfProject.filter((each) => each.id === id))
      await tx.replaceQueueStop({ ...stop, ...kept });
  });
}

async function tellOwnerOfStop(app: Application, due: StopToTell): Promise<{ isRecorded: boolean }> {
  const notTaken = await sendNoticeOfStop(app, due);
  const at = app.clock.now();
  const kept = notTaken.length === 0 ? { ownerToldAt: at } : { lastNoticeNotTakenAt: at };
  const notKept = await describeFailureToRecord(keepInRecordOfStop(app, due, kept));
  app.troubles.tell(
    subjectThatMayWorkAgain(nameTroubleOfNotice(due.project)),
    [...notTaken, ...notKept].map(
      (words) =>
        `The queue of the project ${due.project.id} was stopped, so its owner was to be told. ${words}`,
    ),
  );
  return { isRecorded: notKept.length === 0 };
}

export class NoticesOfStopsBesideWork {
  private readonly app: Application;
  private readonly underWay = new Map<QueueStop["id"], Promise<void>>();
  private readonly stopsNotRecorded = new Set<QueueStop["id"]>();

  constructor(app: Application) {
    this.app = app;
  }

  listUnderWay(): readonly Promise<void>[] {
    return [...this.underWay.values()];
  }

  async tellTroublesAndFindNoticesDue(): Promise<StopToTell[]> {
    const underWayBeforeReading = new Set(this.underWay.keys());
    const queues = await this.app.store.transaction((tx) => readQueuesOfProjects(this.app, tx));
    tellStopsAsTroubles(this.app, queues);
    const now = this.app.clock.now();
    return listStopsToTell(queues, this.app.policy).filter(
      ({ stop: { id }, dueAt }) =>
        dueAt <= now && !underWayBeforeReading.has(id) && !this.stopsNotRecorded.has(id),
    );
  }

  startNotices(due: readonly StopToTell[]): void {
    if (this.app.closing?.hasBegun()) return;
    for (const each of due) {
      const { id } = each.stop;
      const telling = tellOwnerOfStop(this.app, each).then(({ isRecorded }) => {
        // why: a notice whose record cannot be written stays due, and would be sent again with no pause; held by "is sent once, and ends no work, when nothing of it can be recorded"
        if (!isRecorded) this.stopsNotRecorded.add(id);
        this.underWay.delete(id);
      });
      this.underWay.set(id, telling);
      this.app.closing?.keepWorkUntilItEnds(telling);
    }
  }
}
