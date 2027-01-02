import type { Application, Origin, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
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

export async function isInstallationPaused(
  tx: Pick<WorkTransaction, "ordersToHoldBackOf">,
): Promise<boolean> {
  const orders = await tx.ordersToHoldBackOf({ kind: "installation" });
  return orders.some((order) => isOrderStanding(order) && order.kind !== "drain");
}

export async function isProjectHeldBack(
  { store }: Pick<Application, "store">,
  project: ProjectConfig,
): Promise<boolean> {
  const holding = await store.transaction((tx) => readWhatHoldsBackProject(tx, originOfProject(project)));
  return holding.kind !== "nothing";
}
