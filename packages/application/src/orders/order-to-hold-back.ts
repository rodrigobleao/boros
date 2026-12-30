import { type Instant, StreamIdSchema } from "@boros/kernel";
import { z } from "zod";
import type { Awaitable, Origin } from "../ports.ts";

export const MAX_STREAMS_NAMED_BY_DRAIN = 100;

export const OrderIdSchema = z.string().brand<"OrderId">();
export type OrderId = z.infer<typeof OrderIdSchema>;

export type ScopeOfOrder =
  { readonly kind: "installation" } | { readonly kind: "project"; readonly origin: Origin };

const DrainSchema = z
  .object({
    kind: z.literal("drain"),
    streams: z.array(StreamIdSchema).max(MAX_STREAMS_NAMED_BY_DRAIN).readonly(),
  })
  .readonly();
const PauseSchema = z.object({ kind: z.literal("pause") }).readonly();

export const WhatIsOrderedSchema = z.discriminatedUnion("kind", [DrainSchema, PauseSchema]);
export type WhatIsOrdered = z.infer<typeof WhatIsOrderedSchema>;

type Unreadable = { readonly kind: "unreadable" };

export type LifeOfOrder = {
  readonly id: OrderId;
  readonly scope: ScopeOfOrder;
  readonly since: Instant;
  readonly ownerToldAt?: Instant;
  readonly lastNoticeNotTakenAt?: Instant;
  readonly liftedAt?: Instant;
};

export type NewOrderToHoldBack = Pick<LifeOfOrder, "id" | "scope" | "since"> & WhatIsOrdered;

export type OrderToHoldBack = LifeOfOrder & (WhatIsOrdered | Unreadable);

export interface OrderToHoldBackKeeper {
  recordOrderToHoldBack(order: NewOrderToHoldBack): Awaitable<void>;
  recordOwnerToldOfOrder(id: OrderId, toldAt: Instant): Awaitable<void>;
  recordNoticeOfOrderNotTaken(id: OrderId, notTakenAt: Instant): Awaitable<void>;
  recordLiftOfOrder(id: OrderId, liftedAt: Instant): Awaitable<void>;
  ordersToHoldBackOf(scope: ScopeOfOrder): Awaitable<OrderToHoldBack[]>;
}

export function isOrderStanding({ liftedAt }: LifeOfOrder): boolean {
  return liftedAt === undefined;
}

export function readOrderToHoldBack(life: LifeOfOrder, ordered: unknown): OrderToHoldBack {
  const read = WhatIsOrderedSchema.safeParse(ordered);
  return { ...life, ...(read.success ? read.data : { kind: "unreadable" }) };
}
