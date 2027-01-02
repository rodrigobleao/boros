import {
  isInFlight,
  isWaitingForLastWord,
  type StreamId,
  type StreamSnapshot,
  type StreamState,
} from "@boros/kernel";
import { logOf } from "../log/log.ts";
import type { Origin, PendingEffect, WorkTransaction } from "../ports.ts";
import { nameProjectWithOrganization } from "../project/origin-of-project.ts";
import type { OrderId } from "./order-to-hold-back.ts";
import { readWhatHoldsBackProject } from "./what-holds-back.ts";

type OfProject = { readonly origin: Origin };
type ReaderOfOrders = Pick<WorkTransaction, "ordersToHoldBackOf">;
type ReaderOfStream = ReaderOfOrders & Pick<WorkTransaction, "eventsOf">;

export type IsProjectPaused = (stream: OfProject) => boolean;

export type IdsOfPauses = ReadonlySet<OrderId>;

export type HeldByPauses = {
  readonly streamsTakingNoPlace: readonly StreamId[];
  readonly effects: ReadonlySet<PendingEffect>;
};

export async function readPausedProjects(
  tx: ReaderOfOrders,
  streams: readonly OfProject[],
): Promise<IsProjectPaused> {
  const projects = new Map(streams.map(({ origin }) => [nameProjectWithOrganization(origin), origin]));
  const paused = new Set<string>();
  for (const [name, origin] of projects)
    if ((await readWhatHoldsBackProject(tx, origin)).kind === "pause") paused.add(name);
  return ({ origin }) => paused.has(nameProjectWithOrganization(origin));
}

export function isLetEndWhileHeld({ effect }: PendingEffect, state: StreamState | undefined): boolean {
  return effect.kind === "Announce" || (state !== undefined && isWaitingForLastWord(state));
}

export function isWorkGoingOn(
  { id, state }: StreamSnapshot,
  underWay: Pick<ReadonlySet<StreamId>, "has">,
): boolean {
  return isInFlight(state) && underWay.has(id);
}

export function findWhatPausesHold(
  isPaused: IsProjectPaused,
  open: readonly (StreamSnapshot & OfProject)[],
  pending: readonly PendingEffect[],
  underWay: Pick<ReadonlySet<StreamId>, "has">,
): HeldByPauses {
  const states = new Map(open.map(({ id, state }) => [id, state]));
  return {
    streamsTakingNoPlace: open
      .filter((stream) => isPaused(stream) && !isWorkGoingOn(stream, underWay))
      .map(({ id }) => id),
    effects: new Set(
      pending.filter((each) => isPaused(each) && !isLetEndWhileHeld(each, states.get(each.stream))),
    ),
  };
}

async function readWhetherLetEndUnderPause(
  tx: Pick<WorkTransaction, "eventsOf">,
  pending: PendingEffect,
): Promise<boolean> {
  return isLetEndWhileHeld(pending, (await logOf(tx, pending.stream)).state);
}

export async function isEffectHeldByPause(tx: ReaderOfStream, pending: PendingEffect): Promise<boolean> {
  const { kind } = await readWhatHoldsBackProject(tx, pending.origin);
  return kind === "pause" && !(await readWhetherLetEndUnderPause(tx, pending));
}

export async function readIdsOfPauses(tx: ReaderOfOrders, origin: Origin): Promise<IdsOfPauses> {
  const ofInstallation = await tx.ordersToHoldBackOf({ kind: "installation" });
  const ofProject = await tx.ordersToHoldBackOf({ kind: "project", origin });
  const pauses = [...ofInstallation, ...ofProject].filter(({ kind }) => kind !== "drain");
  return new Set(pauses.map(({ id }) => id));
}

async function hasPauseComeSince(tx: ReaderOfOrders, origin: Origin, known: IdsOfPauses): Promise<boolean> {
  return [...(await readIdsOfPauses(tx, origin))].some((id) => !known.has(id));
}

export async function hasPauseReachedProject(
  tx: ReaderOfOrders,
  origin: Origin,
  known: IdsOfPauses,
): Promise<boolean> {
  return (
    (await readWhatHoldsBackProject(tx, origin)).kind === "pause" ||
    (await hasPauseComeSince(tx, origin, known))
  );
}

export async function isAnswerHeldByPause(
  tx: ReaderOfStream,
  pending: PendingEffect,
  known: IdsOfPauses,
): Promise<boolean> {
  return (
    (await hasPauseComeSince(tx, pending.origin, known)) && !(await readWhetherLetEndUnderPause(tx, pending))
  );
}
