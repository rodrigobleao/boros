import type { Instant } from "@boros/kernel";
import { type NoticeAhead, noticeDueAt } from "../log/notices-beside-work.ts";
import { subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { COMMAND_THAT_LIFTS_ORDER, type DrainEndedNotice, writeScopeForNotice } from "./drain-notice.ts";
import { isOrderStanding, type ScopeOfOrder } from "./order-to-hold-back.ts";
import type { StandingDrain } from "./what-holds-back.ts";
import { findWhenLastWorkEnded, readWorkUnderDrain } from "./work-under-drain.ts";

type ScopeWithAddress = { readonly scope: ScopeOfOrder; readonly address: ProjectConfig | undefined };

type DrainOfScope = ScopeWithAddress & { readonly drain: StandingDrain | undefined };

type DrainToTell = {
  readonly address: ProjectConfig;
  readonly drain: StandingDrain;
  readonly streamsWaiting: number;
};

type AppThatDrains = Pick<Application, "projects" | "policy">;

function listScopesWithAddress(projects: readonly ProjectConfig[]): ScopeWithAddress[] {
  const ofProjects = projects.map((project) => ({
    scope: { kind: "project", origin: originOfProject(project) } as const,
    address: project.notices && project,
  }));
  return [
    { scope: { kind: "installation" }, address: projects.find(({ notices }) => notices !== undefined) },
    ...ofProjects,
  ];
}

async function readDrainOfEachScope(
  { projects }: Pick<Application, "projects">,
  tx: Pick<WorkTransaction, "ordersToHoldBackOf">,
): Promise<DrainOfScope[]> {
  const drains: DrainOfScope[] = [];
  for (const each of listScopesWithAddress(projects.all())) {
    const standing = (await tx.ordersToHoldBackOf(each.scope)).find(isOrderStanding);
    drains.push({ ...each, drain: standing?.kind === "drain" ? standing : undefined });
  }
  return drains;
}

async function readDrainsToTell(
  { policy }: Pick<Application, "policy">,
  tx: WorkTransaction,
  drains: readonly DrainOfScope[],
): Promise<DrainToTell[]> {
  const untold = drains.flatMap(({ address, drain }) =>
    address && drain && drain.ownerToldAt === undefined ? [{ address, drain }] : [],
  );
  const toTell: DrainToTell[] = [];
  for (const each of untold) {
    const { isOver, streamsWaiting } = await readWorkUnderDrain(tx, each.drain, policy);
    if (isOver) toTell.push({ ...each, streamsWaiting });
  }
  return toTell;
}

export async function readNoticesOfDrainsAhead(app: AppThatDrains, tx: WorkTransaction): Promise<Instant[]> {
  const toTell = await readDrainsToTell(app, tx, await readDrainOfEachScope(app, tx));
  return toTell.map(({ drain }) => noticeDueAt(drain, app.policy));
}

async function writeNoticeIfStillDue(
  app: AppThatDrains,
  tx: WorkTransaction,
  id: StandingDrain["id"],
): Promise<DrainEndedNotice | undefined> {
  const toTell = await readDrainsToTell(app, tx, await readDrainOfEachScope(app, tx));
  const due = toTell.find(({ drain }) => drain.id === id);
  if (due === undefined) return undefined;
  const { drain, streamsWaiting } = due;
  return {
    kind: "drain_ended",
    id,
    scope: writeScopeForNotice(drain.scope),
    since: drain.since,
    endedAt: await findWhenLastWorkEnded(tx, app, drain),
    streamsWaiting,
    goOnWith: COMMAND_THAT_LIFTS_ORDER,
  };
}

export function nameScope(scope: ScopeOfOrder): string {
  return scope.kind === "installation" ? "the installation" : `the project ${scope.origin.project}`;
}

function nameTroubleOfDrainNotice(scope: ScopeOfOrder): string {
  return `the notice of the drain of ${nameScope(scope)}`;
}

function describeNoticeOfDrain(app: AppThatDrains, { address, drain }: DrainToTell): NoticeAhead {
  const { id, scope } = drain;
  return {
    id,
    dueAt: noticeDueAt(drain, app.policy),
    project: address,
    troubleSubject: nameTroubleOfDrainNotice(scope),
    whyOwnerIsTold: `The drain of ${nameScope(scope)} has nothing left under way, so its owner was to be told.`,
    whenSentAgain: "at the pace of the notices of a stopped queue while the drain stands",
    write: (tx) => writeNoticeIfStillDue(app, tx, id),
    keepTaken: (tx, instant) => tx.recordOwnerToldOfOrder(id, instant),
    keepNotTaken: (tx, instant) => tx.recordNoticeOfOrderNotTaken(id, instant),
  };
}

function endTroublesOfNoticesNotOwed(
  { troubles }: Pick<Application, "troubles">,
  drains: readonly DrainOfScope[],
  idsNotRecorded: ReadonlySet<string>,
): void {
  for (const { scope, drain } of drains) {
    const isTroubled =
      drain !== undefined && (drain.lastNoticeNotTakenAt !== undefined || idsNotRecorded.has(drain.id));
    if (!isTroubled) troubles.tell(subjectThatMayWorkAgain(nameTroubleOfDrainNotice(scope)), []);
  }
}

export async function endTroublesAndReadDrainNotices(
  app: Application,
  idsNotRecorded: ReadonlySet<string>,
): Promise<NoticeAhead[]> {
  const { drains, toTell } = await app.store.transaction(async (tx) => {
    const ofEachScope = await readDrainOfEachScope(app, tx);
    return { drains: ofEachScope, toTell: await readDrainsToTell(app, tx, ofEachScope) };
  });
  endTroublesOfNoticesNotOwed(app, drains, idsNotRecorded);
  return toTell.map((each) => describeNoticeOfDrain(app, each));
}
