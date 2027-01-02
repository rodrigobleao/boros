import type { Cursor } from "../log/cursor.ts";
import type { Application } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import { isOrderStanding, type OrderToHoldBack } from "./order-to-hold-back.ts";

export type LogAndOrdersSeen = {
  readonly endOfLog: Cursor;
  readonly markOfOrders: string;
  readonly isAnyOrderStanding: boolean;
};

export function lookAtLogAndOrders({
  store,
  projects,
}: Pick<Application, "store" | "projects">): Promise<LogAndOrdersSeen> {
  return store.transaction(async (tx) => {
    const orders: OrderToHoldBack[] = [...(await tx.ordersToHoldBackOf({ kind: "installation" }))];
    for (const project of projects.all())
      orders.push(...(await tx.ordersToHoldBackOf({ kind: "project", origin: originOfProject(project) })));
    return {
      endOfLog: await tx.lastCursor(),
      markOfOrders: JSON.stringify(orders.map(({ id, liftedAt }) => [id, liftedAt])),
      isAnyOrderStanding: orders.some(isOrderStanding),
    };
  });
}
