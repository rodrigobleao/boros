import { EffectIdSchema, isWaitingForLastWord, type StreamId } from "@boros/kernel";
import { logOf } from "../log/log.ts";
import type { Application, PendingEffect, Work, WorkTransaction } from "../ports.ts";
import type { LostStartOfWork } from "./lost-start.ts";
import type { EffectRef } from "./run-contract.ts";

/** What starts the name of every run in which boros proposes work. No effect has a name like it. */
export const PROPOSING = "propose-";

/** Whether a run is one in which boros proposes work for itself: no stream asked for it, and none waits for it. */
export function isProposing(run: EffectRef): boolean {
  return run.id.startsWith(PROPOSING);
}

/** What the round of setup of a run is called: the name of the run, marked. */
const SETUP_SUFFIX = "-setup";

/** The round of commands that makes the workspace of a run ready, which is named after the run. */
export function setupOf(pending: Pick<PendingEffect, "stream" | "id">): EffectRef {
  return { stream: pending.stream, id: EffectIdSchema.parse(`${pending.id}${SETUP_SUFFIX}`) };
}

const WRONG_CHANGES_SUFFIX = "-wrong-changes";

export function nameRoundOfWrongChanges({ stream, id }: Pick<PendingEffect, "stream" | "id">): EffectRef {
  return { stream, id: EffectIdSchema.parse(`${id}${WRONG_CHANGES_SUFFIX}`) };
}

/**
 * What carrying out an effect starts outside boros: a session of an agent, a round of gates, or
 * both, since a run is preceded by the commands that make its workspace ready. The effects that
 * only touch the repository start nothing that goes on by itself, and neither does the one that
 * waits for the checks at the remote: those run there, and there is nothing here to stop.
 */
export function workOf(pending: PendingEffect): Work[] {
  const ref = { stream: pending.stream, id: pending.id };
  switch (pending.effect.kind) {
    case "ExecuteRun":
      return [
        { kind: "gates", ref: setupOf(pending) },
        { kind: "run", ref },
      ];
    case "PlanWork":
    case "ReviewChange":
    case "DiagnoseStep":
    case "ReplanWork":
    case "AnalyzeSpending":
    case "AnalyzeLadderEnd":
      return [{ kind: "run", ref }];
    case "RunGates":
      return pending.effect.mendOpen
        ? [
            { kind: "gates", ref },
            { kind: "gates", ref: nameRoundOfWrongChanges(pending) },
          ]
        : [{ kind: "gates", ref }];
    default:
      return [];
  }
}

export async function isStillPending(
  tx: Pick<WorkTransaction, "pendingEffects">,
  { id }: Pick<PendingEffect, "id">,
): Promise<boolean> {
  return (await tx.pendingEffects()).some((each) => each.id === id);
}

export async function stopWorkOfEffects(
  { underWay }: Pick<Application, "underWay">,
  effects: readonly PendingEffect[],
): Promise<void> {
  for (const work of effects.flatMap(workOf)) await underWay.stop(work);
}

function nameOf(work: Work): string {
  return `${work.kind} ${work.ref.stream} ${work.ref.id}`;
}

export async function stopStrays(app: Pick<Application, "store" | "underWay">): Promise<number> {
  const { pending, toldToEnd } = await app.store.transaction(async (tx) => {
    const pending = await tx.pendingEffects();
    const toldToEnd: PendingEffect[] = [];
    for (const each of pending) {
      // Read so that a log that cannot be read stops no start of boros: such a stream is not stopping.
      if (isWaitingForLastWord((await logOf(tx, each.stream)).state)) toldToEnd.push(each);
    }
    return { pending, toldToEnd };
  });
  const waitedFor = new Set(pending.flatMap(workOf).map(nameOf));
  // A run in which boros proposes work is of no stream and writes nowhere: the next reading finds it again.
  const ofStreams = (await app.underWay.list()).filter((work) => !isProposing(work.ref));
  const strays = ofStreams.filter((work) => !waitedFor.has(nameOf(work)));
  const toStop = [...strays, ...toldToEnd.flatMap(workOf)];
  for (const work of toStop) await app.underWay.stop(work);
  return toStop.length;
}

export async function wasEffectEndedForNow(
  { underWay }: Pick<Application, "underWay">,
  pending: PendingEffect,
): Promise<boolean> {
  for (const work of workOf(pending)) if (await underWay.wasEndedForNow(work)) return true;
  return false;
}

export type LeftByWork =
  | { readonly kind: "ended"; readonly work: Work; readonly start: string; readonly count: number }
  | { readonly kind: "lost"; readonly work: Work; readonly start: string; readonly lost: LostStartOfWork }
  | { readonly kind: "failed"; readonly why: string };

export interface ReaderOfLostStarts {
  listLostStarts(run: EffectRef): Promise<readonly LostStartOfWork[]>;
}

export interface EnderOfWorkForNow {
  endForNow(work: Work): Promise<void>;
  wasEndedForNow(work: Work): Promise<boolean>;
}

export interface ListerOfRunsOfStream {
  listRunsUnderWayOfStream(stream: StreamId): Promise<EffectRef[]>;
}

export interface EnderOfProcessesLeft {
  endProcessesLeftByEndedWork(): Promise<LeftByWork[]>;
  processesEndedAfterWork(work: Work): Promise<LeftByWork[]>;
}

export type KeeperOfWorkOutside = EnderOfProcessesLeft & EnderOfWorkForNow & ListerOfRunsOfStream;
