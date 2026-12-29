import type { StreamId } from "@boros/kernel";
import { originOf } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import {
  isOrderStanding,
  OrderIdSchema,
  type OrderToHoldBack,
  type ScopeOfOrder,
  type WhatIsOrdered,
  WhatIsOrderedSchema,
} from "./order-to-hold-back.ts";

export type AnswerToOrder =
  | { readonly kind: "given" | "stood_already"; readonly order: OrderToHoldBack }
  | { readonly kind: "refused"; readonly namesOutsideScope: readonly StreamId[] };

export type AnswerToLift =
  { readonly kind: "lifted"; readonly order: OrderToHoldBack } | { readonly kind: "none_stood" };

async function isStreamInScope(
  tx: Pick<WorkTransaction, "eventsOf">,
  scope: ScopeOfOrder,
  stream: StreamId,
): Promise<boolean> {
  const origin = originOf((await logOf(tx, stream)).history);
  if (origin === undefined || scope.kind === "installation") return origin !== undefined;
  return origin.organization === scope.origin.organization && origin.project === scope.origin.project;
}

async function listNamesOutsideScope(
  tx: Pick<WorkTransaction, "eventsOf">,
  scope: ScopeOfOrder,
  ordered: WhatIsOrdered,
): Promise<StreamId[]> {
  const outside: StreamId[] = [];
  for (const name of ordered.kind === "drain" ? ordered.streams : [])
    if (!(await isStreamInScope(tx, scope, name))) outside.push(name);
  return outside;
}

function namesSameStreams(one: readonly StreamId[], other: readonly StreamId[]): boolean {
  const [names, otherNames] = [new Set(one), new Set(other)];
  return names.size === otherNames.size && one.every((name) => otherNames.has(name));
}

function isSameOrder(standing: OrderToHoldBack, ordered: WhatIsOrdered): boolean {
  if (standing.kind === "drain" && ordered.kind === "drain")
    return namesSameStreams(standing.streams, ordered.streams);
  return standing.kind === ordered.kind;
}

async function findStandingOrder(
  tx: Pick<WorkTransaction, "ordersToHoldBackOf">,
  scope: ScopeOfOrder,
): Promise<OrderToHoldBack | undefined> {
  return (await tx.ordersToHoldBackOf(scope)).find(isOrderStanding);
}

export async function giveOrderToHoldBack(
  { store, clock, ids }: Pick<Application, "store" | "clock" | "ids">,
  scope: ScopeOfOrder,
  asked: WhatIsOrdered,
): Promise<AnswerToOrder> {
  const ordered = WhatIsOrderedSchema.parse(asked);
  return store.transaction(async (tx) => {
    const namesOutsideScope = await listNamesOutsideScope(tx, scope, ordered);
    if (namesOutsideScope.length > 0) return { kind: "refused", namesOutsideScope };
    const standing = await findStandingOrder(tx, scope);
    if (standing && isSameOrder(standing, ordered)) return { kind: "stood_already", order: standing };
    const since = clock.now();
    if (standing) await tx.recordLiftOfOrder(standing.id, since);
    const order = { id: OrderIdSchema.parse(ids.next()), scope, since, ...ordered };
    await tx.recordOrderToHoldBack(order);
    return { kind: "given", order };
  });
}

export function liftOrderToHoldBack(
  { store, clock }: Pick<Application, "store" | "clock">,
  scope: ScopeOfOrder,
): Promise<AnswerToLift> {
  return store.transaction(async (tx) => {
    const standing = await findStandingOrder(tx, scope);
    if (!standing) return { kind: "none_stood" };
    const liftedAt = clock.now();
    await tx.recordLiftOfOrder(standing.id, liftedAt);
    return { kind: "lifted", order: { ...standing, liftedAt } };
  });
}
