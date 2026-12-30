import {
  followNamesOfDrain,
  isUnfinished,
  type Policy,
  type StreamId,
  type StreamInReach,
  streamsHeldByDrains,
} from "@boros/kernel";
import { logOf } from "../log/log.ts";
import { hasStreamStarted, streamsNamedUntilFirstStart } from "../log/named-streams.ts";
import { type OpenStream, readOpenStreams, willBeTakenUpAgain } from "../log/open-streams.ts";
import type { Origin, WorkTransaction } from "../ports.ts";
import { nameProjectWithOrganization } from "../project/origin-of-project.ts";
import { readWhatHoldsBackProject, type WhatHoldsBackProject } from "./what-holds-back.ts";

type ReaderOfOrders = Pick<WorkTransaction, "ordersToHoldBackOf" | "eventsOf">;

function listNamesInEachOrder(holding: WhatHoldsBackProject): readonly (readonly StreamId[])[] {
  switch (holding.kind) {
    case "nothing":
      return [];
    case "pause":
      return [[]];
    case "drain":
      return holding.drains.map(({ streams }) => streams);
  }
}

export async function readReachOfNames(
  tx: Pick<WorkTransaction, "eventsOf">,
  names: readonly StreamId[],
): Promise<ReadonlySet<StreamId>> {
  const streamsRead = new Map<StreamId, StreamInReach>();
  for (;;) {
    const { reached, notRead } = followNamesOfDrain(names, streamsRead);
    if (notRead.length === 0) return reached;
    for (const id of notRead) {
      const { history, state } = await logOf(tx, id);
      streamsRead.set(id, { state, comesAfter: streamsNamedUntilFirstStart(history) });
    }
  }
}

export async function readStreamsHeldByOrders(
  tx: ReaderOfOrders,
  open: readonly OpenStream[],
): Promise<ReadonlySet<StreamId>> {
  const projects = new Map(open.map(({ origin }) => [nameProjectWithOrganization(origin), origin]));
  const held = new Set<StreamId>();
  for (const [name, origin] of projects) {
    const reachOfEachOrder: ReadonlySet<StreamId>[] = [];
    for (const names of listNamesInEachOrder(await readWhatHoldsBackProject(tx, origin)))
      reachOfEachOrder.push(await readReachOfNames(tx, names));
    const ofProject = open
      .filter((stream) => nameProjectWithOrganization(stream.origin) === name)
      .map(({ id, history }) => ({ id, hasStarted: hasStreamStarted(history) }));
    for (const id of streamsHeldByDrains(ofProject, reachOfEachOrder)) held.add(id);
  }
  return held;
}

export function hasWorkAhead({ state, history }: OpenStream, policy: Policy): boolean {
  return isUnfinished(state) || willBeTakenUpAgain(history, policy);
}

export async function mayRehearsalStartUnderOrders(
  tx: ReaderOfOrders & Pick<WorkTransaction, "openStreams">,
  origin: Origin,
  policy: Policy,
): Promise<boolean> {
  const { kind } = await readWhatHoldsBackProject(tx, origin);
  if (kind !== "drain") return kind === "nothing";
  const open = await readOpenStreams(tx);
  const held = await readStreamsHeldByOrders(tx, open);
  const name = nameProjectWithOrganization(origin);
  return open
    .filter((stream) => nameProjectWithOrganization(stream.origin) === name && !held.has(stream.id))
    .some((stream) => hasWorkAhead(stream, policy));
}
