import {
  askForWork,
  OrderIdSchema,
  type OrderToHoldBack,
  type ProjectConfig,
  readOrderToHoldBack,
  type ScopeOfOrder,
} from "@boros/application";
import { ActorIdSchema, InstantSchema, StreamIdSchema } from "@boros/kernel";
import { type CommandLineBench, type Done, SHOP } from "./command-line-bench.ts";

export const scopeOf = ({ organization, id }: ProjectConfig): ScopeOfOrder => ({
  kind: "project",
  origin: { organization, project: id },
});
export const OF_SHOP = scopeOf(SHOP);
export const OF_ALL: ScopeOfOrder = { kind: "installation" };
export const SINCE = "2026-12-29T10:00:00.000Z";

export const PAUSE = { kind: "pause" };
export const DRAIN = { kind: "drain", streams: [] };

export function orderStanding(scope: ScopeOfOrder, ordered: unknown, since = SINCE): OrderToHoldBack {
  const life = { id: OrderIdSchema.parse("order"), scope, since: InstantSchema.parse(Date.parse(since)) };
  return readOrderToHoldBack(life, ordered);
}

export const refusedAsUsage = (why: string): Done => ({
  code: 2,
  errorOutput: "",
  errorOutputOfProcess: `boros: ${why}\n`,
});

export async function askFor(bench: CommandLineBench, project: ProjectConfig, name: string): Promise<void> {
  const ana = { kind: "person", id: ActorIdSchema.parse("ana") } as const;
  const stream = StreamIdSchema.parse(name);
  await askForWork(bench.app, { project, actor: ana }, { stream, intent: "Sell books." });
}

export function readOrders(bench: CommandLineBench, scope: ScopeOfOrder): Promise<OrderToHoldBack[]> {
  return bench.app.store.transaction((tx) => tx.ordersToHoldBackOf(scope));
}
