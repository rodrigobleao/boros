import type { Instant, Policy } from "@boros/kernel";
import { type NoticeAhead, noticeDueAt } from "../log/notices-beside-work.ts";
import type { OpenTrouble } from "../log/open-troubles.ts";
import { subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { writeInstantAsDate } from "../shared/text.ts";
import { isQueueStopStanding, type QueueStop } from "./queue-stop.ts";
import { writeNoticeOfQueueStop } from "./queue-stop-notice.ts";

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

function keepInRecordOfStop(
  { project, stop: { id } }: StopToTell,
  nameKept: (instant: Instant) => KeptOfNotice,
): NoticeAhead["keepTaken"] {
  return async (tx, instant) => {
    const stopsOfProject = await tx.queueStopsOf(originOfProject(project));
    for (const stop of stopsOfProject.filter((each) => each.id === id))
      await tx.replaceQueueStop({ ...stop, ...nameKept(instant) });
  };
}

function describeNoticeOfStop(due: StopToTell): NoticeAhead {
  const { project, stop, dueAt } = due;
  return {
    id: stop.id,
    dueAt,
    project,
    troubleSubject: nameTroubleOfNotice(project),
    whyOwnerIsTold: `The queue of the project ${project.id} was stopped, so its owner was to be told.`,
    whenSentAgain: "at the pace of the rehearsals while the stop stands",
    write: (tx) => writeNoticeOfQueueStop(tx, stop),
    keepTaken: keepInRecordOfStop(due, (ownerToldAt) => ({ ownerToldAt })),
    keepNotTaken: keepInRecordOfStop(due, (lastNoticeNotTakenAt) => ({ lastNoticeNotTakenAt })),
  };
}

export async function tellStopsAndReadNotices(app: Application): Promise<NoticeAhead[]> {
  const queues = await app.store.transaction((tx) => readQueuesOfProjects(app, tx));
  tellStopsAsTroubles(app, queues);
  return listStopsToTell(queues, app.policy).map(describeNoticeOfStop);
}
