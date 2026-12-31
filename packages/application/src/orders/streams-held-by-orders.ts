import {
  followNamesAndParts,
  isUnfinished,
  type Policy,
  type StreamId,
  streamsHeldByDrains,
} from "@boros/kernel";
import { hasStreamStarted, type ReadLog, readEachLogOnce, readWholeReach } from "../log/named-streams.ts";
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

export function readReachOfNames(
  names: readonly StreamId[],
  readLog: ReadLog,
): Promise<ReadonlySet<StreamId>> {
  return readWholeReach((streamsRead) => followNamesAndParts(names, streamsRead), readLog);
}

export async function readStreamsHeldByOrders(
  tx: Pick<WorkTransaction, "ordersToHoldBackOf">,
  open: readonly OpenStream[],
  readLog: ReadLog,
): Promise<ReadonlySet<StreamId>> {
  const projects = new Map(open.map(({ origin }) => [nameProjectWithOrganization(origin), origin]));
  const held = new Set<StreamId>();
  for (const [name, origin] of projects) {
    const reachOfEachOrder: ReadonlySet<StreamId>[] = [];
    for (const names of listNamesInEachOrder(await readWhatHoldsBackProject(tx, origin)))
      reachOfEachOrder.push(await readReachOfNames(names, readLog));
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
  const held = await readStreamsHeldByOrders(tx, open, readEachLogOnce(tx));
  const name = nameProjectWithOrganization(origin);
  return open
    .filter((stream) => nameProjectWithOrganization(stream.origin) === name && !held.has(stream.id))
    .some((stream) => hasWorkAhead(stream, policy));
}
