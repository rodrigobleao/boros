import {
  type Instant,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { expect } from "vitest";
import { handleCommand } from "../log/handle-command.ts";
import { giveOrderToHoldBack, liftOrderToHoldBack } from "../orders/give-order.ts";
import {
  MAX_STREAMS_NAMED_BY_DRAIN,
  type NewOrderToHoldBack,
  OrderIdSchema,
  type OrderToHoldBack,
  type ScopeOfOrder,
  type WhatIsOrdered,
} from "../orders/order-to-hold-back.ts";
import type { Origin, WorkStore } from "../ports.ts";
import type { TestApplication } from "./fakes.ts";
import { fromOwner, oneStep } from "./requests.ts";

const originNamed = (organization: string, project: string): Origin => ({
  organization: OrganizationIdSchema.parse(organization),
  project: ProjectIdSchema.parse(project),
});

export const SHOP_OF_ACME = originNamed("acme", "shop");
export const BLOG_OF_ACME = originNamed("acme", "blog");
export const SHOP_OF_RIVAL = originNamed("rival", "shop");

export const ON_INSTALLATION: ScopeOfOrder = { kind: "installation" };
export const ON_SHOP: ScopeOfOrder = { kind: "project", origin: SHOP_OF_ACME };
export const ON_BLOG: ScopeOfOrder = { kind: "project", origin: BLOG_OF_ACME };
export const ON_SHOP_OF_RIVAL: ScopeOfOrder = { kind: "project", origin: SHOP_OF_RIVAL };
export const EVERY_SCOPE = [ON_INSTALLATION, ON_SHOP, ON_BLOG, ON_SHOP_OF_RIVAL];

export const PAUSE: WhatIsOrdered = { kind: "pause" };

export function drainNaming(...streams: string[]): Extract<WhatIsOrdered, { readonly kind: "drain" }> {
  return { kind: "drain", streams: streams.map((stream) => StreamIdSchema.parse(stream)) };
}

export const DRAIN_THAT_CANNOT_BE_READ = drainNaming(
  ...Array.from({ length: MAX_STREAMS_NAMED_BY_DRAIN + 1 }, (_, index) => `stream-${index}`),
);

export function newOrder(
  scope: ScopeOfOrder,
  id: string,
  ordered: WhatIsOrdered,
  since = 5,
): NewOrderToHoldBack {
  return { id: OrderIdSchema.parse(id), scope, since: instantOfMs(since), ...ordered };
}

export function instantOfMs(ms: number): Instant {
  return InstantSchema.parse(ms);
}

export function recordOrdersIn(store: WorkStore, ...orders: NewOrderToHoldBack[]): Promise<void> {
  return store.transaction(async (tx) => {
    for (const order of orders) await tx.recordOrderToHoldBack(order);
  });
}

export function readOrdersIn(store: WorkStore, scope: ScopeOfOrder): Promise<OrderToHoldBack[]> {
  return store.transaction((tx) => tx.ordersToHoldBackOf(scope));
}

export async function planStreamOf(app: TestApplication, origin: Origin, name: string): Promise<StreamId> {
  const stream = StreamIdSchema.parse(name);
  const meta = { ...fromOwner(`plan-${name}`), ...origin };
  const command = { type: "PlanStream", intent: "Sell books", plan: oneStep } as const;
  await app.store.transaction((tx) => handleCommand(app, tx, meta, stream, command));
  return stream;
}

export async function drainOn(
  app: TestApplication,
  scope: ScopeOfOrder,
  ...streams: readonly string[]
): Promise<void> {
  const { kind } = await giveOrderToHoldBack(app, scope, drainNaming(...streams));
  expect(kind).toBe("given");
}

export async function liftDrainOn(app: TestApplication, scope: ScopeOfOrder): Promise<void> {
  expect((await liftOrderToHoldBack(app, scope)).kind).toBe("lifted");
}
