import {
  type CommitId,
  findCommitKeptForAuthorization,
  isWaitingForOwner,
  type Policy,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import type { InstallationRecord } from "../installation/installation.ts";
import { type Log, logOf } from "../log/log.ts";
import { willBeTakenUpAgain } from "../log/open-streams.ts";
import type { Application, StoredEvent, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { isQueueStopStanding, type QueueStop } from "../queue/queue-stop.ts";
import type { Look } from "../reports/look.ts";
import { listNewestAnswersOfIssues } from "../reports/newest-answers-of-issues.ts";
import type { WaitingForOwner } from "../reports/waiting-for-owner.ts";

export type WaitingInProject = {
  readonly project: ProjectConfig["id"];
  readonly waiting: readonly WaitingForOwner[];
};

type ReaderOfWhatWaits = Pick<
  WorkTransaction,
  "eventsOf" | "looksOf" | "queueStopsOf" | "installationRecords"
>;

type StreamsToJudge = {
  readonly streams: readonly StreamId[];
  readonly policy: Policy;
  readonly logsAlreadyRead?: ReadonlyMap<StreamId, Log>;
};

type LastPark = {
  readonly meta: StoredEvent["meta"];
  readonly body: Extract<StoredEvent["body"], { readonly type: "StreamParked" }>;
};

function findLastPark(history: readonly StoredEvent[]): LastPark | undefined {
  return history.flatMap(({ meta, body }) => (body.type === "StreamParked" ? [{ meta, body }] : [])).at(-1);
}

function describeWaitOfStream(state: StreamState, { meta, body }: LastPark): WaitingForOwner {
  const { id: key, occurredAt: since, stream } = meta;
  const commit = findCommitKeptForAuthorization(state);
  return commit === undefined
    ? { kind: "parked", key, since, stream, reason: body.reason }
    : { kind: "authorization", key, since, stream, commit };
}

async function listStreamsThatWait(
  tx: ReaderOfWhatWaits,
  { streams, policy, logsAlreadyRead }: StreamsToJudge,
  isQueueOfProjectStopped: boolean,
): Promise<WaitingForOwner[]> {
  const findLog = async (stream: StreamId) => logsAlreadyRead?.get(stream) ?? (await logOf(tx, stream));
  const waiting: WaitingForOwner[] = [];
  for (const stream of streams) {
    const { history, state } = await findLog(stream);
    const park = findLastPark(history);
    if (park === undefined) continue;
    const { cameAfter } = park.body;
    const isWaiting = isWaitingForOwner({
      kind: "stream",
      state,
      willBeTakenUpAgain: willBeTakenUpAgain(history, policy),
      isQueueOfProjectStopped,
      cameAfter: cameAfter && (await findLog(cameAfter)).state,
    });
    if (isWaiting) waiting.push(describeWaitOfStream(state, park));
  }
  return waiting;
}

function listStopsThatWait(stops: readonly QueueStop[]): WaitingForOwner[] {
  return stops
    .filter((stop) => isWaitingForOwner({ kind: "queue_stop", isStanding: isQueueStopStanding(stop) }))
    .map(({ id, since }) => ({ kind: "queue_stopped", key: id, since }));
}

function listIssuesThatWait({ issues }: ProjectConfig, looks: readonly Look[]): WaitingForOwner[] {
  const areIssuesOfProjectRead = issues?.read !== undefined;
  return [...listNewestAnswersOfIssues(looks).values()]
    .filter(({ answer }) =>
      isWaitingForOwner({ kind: "issue", newestAnswer: answer.kind, areIssuesOfProjectRead }),
    )
    .map(({ number, page, digest, readAt }) => ({
      kind: "decision",
      key: digest,
      since: readAt,
      issue: { number, page },
    }));
}

type MaySayWhatStarted = {
  readonly kind: InstallationRecord["kind"];
  readonly commit?: CommitId | undefined;
};

function commitThatStarted({ commit }: MaySayWhatStarted): CommitId | undefined {
  return commit;
}

function listRefusedVersionsThatWait(
  { selfUpdate }: ProjectConfig,
  records: readonly InstallationRecord[],
): WaitingForOwner[] {
  return records.flatMap((record, place): WaitingForOwner[] => {
    if (record.kind !== "updateRefused") return [];
    const recordedSince = records.slice(place + 1);
    const isWaiting = isWaitingForOwner({
      kind: "refused_version",
      isTrunkOfProjectFollowed: selfUpdate === true,
      isNewestRefusal: !recordedSince.some(({ kind }) => kind === "updateRefused"),
      stage: record.stage,
      ranWhenRefused: record.running,
      startedSince: recordedSince.map(commitThatStarted),
    });
    const { tried, at } = record;
    return isWaiting ? [{ kind: "update_refused", key: tried, since: at, commit: tried }] : [];
  });
}

export async function listWhatWaitsForOwner(
  tx: ReaderOfWhatWaits,
  project: ProjectConfig,
  toJudge: StreamsToJudge,
): Promise<WaitingForOwner[]> {
  const origin = originOfProject(project);
  const stops = await tx.queueStopsOf(origin);
  return [
    ...listStopsThatWait(stops),
    ...listRefusedVersionsThatWait(project, await tx.installationRecords()),
    ...(await listStreamsThatWait(tx, toJudge, stops.some(isQueueStopStanding))),
    ...listIssuesThatWait(project, await tx.looksOf(origin)),
  ];
}

export function listWhatWaitsInEveryProject({
  store,
  projects,
  policy,
}: Pick<Application, "store" | "projects" | "policy">): Promise<WaitingInProject[]> {
  return store.transaction(async (tx) => {
    const found: WaitingInProject[] = [];
    for (const project of projects.all()) {
      const streams = await tx.streamsOf(originOfProject(project));
      const waiting = await listWhatWaitsForOwner(tx, project, { streams, policy });
      found.push({ project: project.id, waiting });
    }
    return found;
  });
}
