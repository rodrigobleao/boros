import { StreamIdSchema } from "@boros/kernel";
import { isProposing } from "../agent/work.ts";
import { originOf } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import { type AnswerToOrder, giveOrderToHoldBack } from "../orders/give-order.ts";
import type { ScopeOfOrder } from "../orders/order-to-hold-back.ts";
import { isInstallationPaused, readWhatHoldsBackProject } from "../orders/what-holds-back.ts";
import type { Application, Origin, Work, WorkTransaction } from "../ports.ts";
import { nameProjectWithOrganization, originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { nameRehearsal } from "../queue/rehearsal.ts";

const TROUBLE_SUBJECT_OF_WORK_UNDER_PAUSE = "the work that a pause ends";

type EnderOfPausedWork = Pick<Application, "store" | "underWay" | "projects" | "ids">;

export type WorkEnded = { readonly ended: number; readonly notEnded: readonly string[] };

export type AnswerToPause = AnswerToOrder & WorkEnded;

function isReadingOrRehearsalOf(
  { ids }: Pick<Application, "ids">,
  project: ProjectConfig,
  { ref }: Work,
): boolean {
  if (isProposing(ref)) return ref.stream === StreamIdSchema.parse(project.id);
  return ref.stream === nameRehearsal(ids, project).stream;
}

async function findOriginOfWork(
  app: EnderOfPausedWork,
  tx: Pick<WorkTransaction, "eventsOf">,
  work: Work,
): Promise<Origin | undefined> {
  const project = app.projects.all().find((each) => isReadingOrRehearsalOf(app, each, work));
  return project ? originOfProject(project) : originOf((await logOf(tx, work.ref.stream)).history);
}

function isScopeOver(scope: ScopeOfOrder, origin: Origin | undefined): boolean {
  if (scope.kind === "installation") return true;
  return (
    origin !== undefined && nameProjectWithOrganization(origin) === nameProjectWithOrganization(scope.origin)
  );
}

async function isWorkPaused(tx: WorkTransaction, origin: Origin | undefined): Promise<boolean> {
  if (origin === undefined) return isInstallationPaused(tx);
  return (await readWhatHoldsBackProject(tx, origin)).kind === "pause";
}

async function endWorkPausedIn(app: EnderOfPausedWork, scope: ScopeOfOrder): Promise<WorkEnded> {
  const notEnded: string[] = [];
  let ended = 0;
  for (const work of await app.underWay.list()) {
    // why: the pause may be lifted while the work before is ended, and what started again since is not to be ended; held by "ends nothing more once the pause was lifted while it ended the work before"
    const isToEnd = await app.store.transaction(async (tx) => {
      const origin = await findOriginOfWork(app, tx, work);
      return isScopeOver(scope, origin) && (await isWorkPaused(tx, origin));
    });
    if (!isToEnd) continue;
    try {
      await app.underWay.endForNow(work);
      ended += 1;
    } catch (failure) {
      const { kind, ref } = work;
      notEnded.push(`The ${kind} ${ref.id} of the stream ${ref.stream} may still go on: ${saidBy(failure)}`);
    }
  }
  return { ended, notEnded };
}

export async function giveOrderToPause(
  app: EnderOfPausedWork & Pick<Application, "clock">,
  scope: ScopeOfOrder,
): Promise<AnswerToPause> {
  const given = await giveOrderToHoldBack(app, scope, { kind: "pause" });
  return { ...given, ...(await endWorkPausedIn(app, scope)) };
}

async function isAnyProjectPaused({ projects }: EnderOfPausedWork, tx: WorkTransaction): Promise<boolean> {
  for (const project of projects.all()) if (await isWorkPaused(tx, originOfProject(project))) return true;
  return false;
}

export async function endWorkUnderPauses(
  app: EnderOfPausedWork & Pick<Application, "troubles">,
): Promise<void> {
  if (!(await app.store.transaction((tx) => isAnyProjectPaused(app, tx)))) return;
  const { notEnded } = await endWorkPausedIn(app, { kind: "installation" });
  app.troubles.tell(subjectThatEnded(TROUBLE_SUBJECT_OF_WORK_UNDER_PAUSE), notEnded);
}
