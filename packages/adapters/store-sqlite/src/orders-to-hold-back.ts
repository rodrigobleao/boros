import type { DatabaseSync } from "node:sqlite";
import {
  OrderIdSchema,
  type OrderToHoldBack,
  type OrderToHoldBackKeeper,
  readOrderToHoldBack,
  type ScopeOfOrder,
} from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { z } from "zod";
import { jsonIn } from "./rows.ts";

const NAME_THAT_NO_PROJECT_HAS = "";

const OrderRowSchema = z.object({
  id: OrderIdSchema,
  since: InstantSchema,
  owner_told_at: InstantSchema.nullable(),
  last_notice_not_taken_at: InstantSchema.nullable(),
  lifted_at: InstantSchema.nullable(),
  body: z.string(),
});

function namesOfScope(scope: ScopeOfOrder): [organization: string, project: string] {
  return scope.kind === "installation"
    ? [NAME_THAT_NO_PROJECT_HAS, NAME_THAT_NO_PROJECT_HAS]
    : [scope.origin.organization, scope.origin.project];
}

function orderToHoldBackIn(scope: ScopeOfOrder, row: unknown): OrderToHoldBack {
  const {
    id,
    since,
    owner_told_at: ownerToldAt,
    last_notice_not_taken_at: lastNoticeNotTakenAt,
    lifted_at: liftedAt,
    body,
  } = OrderRowSchema.parse(row);
  const told = ownerToldAt === null ? {} : { ownerToldAt };
  const notTaken = lastNoticeNotTakenAt === null ? {} : { lastNoticeNotTakenAt };
  const lifted = liftedAt === null ? {} : { liftedAt };
  return readOrderToHoldBack({ id, scope, since, ...told, ...notTaken, ...lifted }, jsonIn(body));
}

export function keepOrdersToHoldBackIn(db: DatabaseSync): OrderToHoldBackKeeper {
  return {
    recordOrderToHoldBack: ({ id, scope, since, ...ordered }) => {
      db.prepare(
        "insert into orders_to_hold_back (id, organization, project, since, body) values (?, ?, ?, ?, ?) on conflict do nothing",
      ).run(id, ...namesOfScope(scope), since, JSON.stringify(ordered));
    },
    recordOwnerToldOfOrder: (id, toldAt) => {
      db.prepare(
        "update orders_to_hold_back set owner_told_at = ? where id = ? and owner_told_at is null",
      ).run(toldAt, id);
    },
    recordNoticeOfOrderNotTaken: (id, notTakenAt) => {
      db.prepare("update orders_to_hold_back set last_notice_not_taken_at = ? where id = ?").run(
        notTakenAt,
        id,
      );
    },
    recordLiftOfOrder: (id, liftedAt) => {
      db.prepare("update orders_to_hold_back set lifted_at = ? where id = ? and lifted_at is null").run(
        liftedAt,
        id,
      );
    },
    ordersToHoldBackOf: (scope) =>
      db
        .prepare(
          "select id, since, owner_told_at, last_notice_not_taken_at, lifted_at, body from orders_to_hold_back where organization = ? and project = ? order by position",
        )
        .all(...namesOfScope(scope))
        .map((row) => orderToHoldBackIn(scope, row)),
  };
}
