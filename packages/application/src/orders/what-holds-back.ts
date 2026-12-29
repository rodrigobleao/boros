import type { StreamId } from "@boros/kernel";
import type { Origin, WorkTransaction } from "../ports.ts";
import { isOrderStanding, type OrderToHoldBack } from "./order-to-hold-back.ts";

export type StandingDrain = Extract<OrderToHoldBack, { readonly kind: "drain" }>;
export type StandingPause = Exclude<OrderToHoldBack, StandingDrain>;

export type WhatHoldsBackProject =
  | { readonly kind: "nothing" }
  | { readonly kind: "pause"; readonly pauses: readonly StandingPause[] }
  | { readonly kind: "drain"; readonly drains: readonly StandingDrain[] };

export async function readWhatHoldsBackProject(
  tx: Pick<WorkTransaction, "ordersToHoldBackOf">,
  origin: Origin,
): Promise<WhatHoldsBackProject> {
  const ofInstallation = await tx.ordersToHoldBackOf({ kind: "installation" });
  const ofProject = await tx.ordersToHoldBackOf({ kind: "project", origin });
  const standing = [...ofInstallation, ...ofProject].filter(isOrderStanding);
  const drains: StandingDrain[] = [];
  const pauses: StandingPause[] = [];
  for (const order of standing) {
    if (order.kind === "drain") drains.push(order);
    else pauses.push(order);
  }
  if (pauses.length > 0) return { kind: "pause", pauses };
  return drains.length > 0 ? { kind: "drain", drains } : { kind: "nothing" };
}

export function isStreamNamedByEveryDrain(stream: StreamId, drains: readonly StandingDrain[]): boolean {
  return drains.every(({ streams }) => streams.includes(stream));
}
