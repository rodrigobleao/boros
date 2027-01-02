import { readOpenStreams } from "../log/open-streams.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import { nameProjectWithOrganization, originOfProject } from "../project/origin-of-project.ts";
import { type AnswerToLift, liftOrderToHoldBack } from "./give-order.ts";
import { isOrderStanding, type OrderToHoldBack, type ScopeOfOrder } from "./order-to-hold-back.ts";

export type AnswerToGo = AnswerToLift & { readonly stillStanding: readonly OrderToHoldBack[] };

async function listScopesThatHoldToo(
  { projects }: Pick<Application, "projects">,
  tx: WorkTransaction,
  scope: ScopeOfOrder,
): Promise<ScopeOfOrder[]> {
  if (scope.kind === "project") return [{ kind: "installation" }];
  const ofOpenStreams = (await readOpenStreams(tx)).map(({ origin }) => origin);
  const origins = [...projects.all().map(originOfProject), ...ofOpenStreams];
  const byName = new Map(origins.map((origin) => [nameProjectWithOrganization(origin), origin]));
  return [...byName.values()].map((origin) => ({ kind: "project", origin }));
}

export async function giveOrderToGoOn(
  app: Pick<Application, "store" | "clock" | "projects">,
  scope: ScopeOfOrder,
): Promise<AnswerToGo> {
  const answer = await liftOrderToHoldBack(app, scope);
  const stillStanding = await app.store.transaction(async (tx) => {
    const orders: OrderToHoldBack[] = [];
    for (const other of await listScopesThatHoldToo(app, tx, scope))
      orders.push(...(await tx.ordersToHoldBackOf(other)));
    return orders.filter(isOrderStanding);
  });
  return { ...answer, stillStanding };
}
