import type { StreamId } from "@boros/kernel";
import { readEachLogOnce } from "../log/named-streams.ts";
import { readOpenStreams } from "../log/open-streams.ts";
import type { Application } from "../ports.ts";
import { type AnswerToOrder, giveOrderToHoldBack } from "./give-order.ts";
import type { ScopeOfOrder } from "./order-to-hold-back.ts";
import { readPausedProjects } from "./pauses-of-project.ts";
import { hasWorkAhead, readStreamsHeldByOrders } from "./streams-held-by-orders.ts";
import { isOriginInScope } from "./work-under-drain.ts";

export type StreamsUnderOrders = { readonly goingOn: number; readonly waiting: number };

export type AnswerToDrain =
  | (Extract<AnswerToOrder, { readonly order: unknown }> & { readonly streams: StreamsUnderOrders })
  | Extract<AnswerToOrder, { readonly kind: "refused" }>;

function countStreamsUnderOrders(
  { store, policy }: Pick<Application, "store" | "policy">,
  scope: ScopeOfOrder,
): Promise<StreamsUnderOrders> {
  return store.transaction(async (tx) => {
    const ahead = (await readOpenStreams(tx)).filter(
      (stream) => isOriginInScope(scope, stream.origin) && hasWorkAhead(stream, policy),
    );
    const isPaused = await readPausedProjects(tx, ahead);
    const held = await readStreamsHeldByOrders(tx, ahead, readEachLogOnce(tx));
    const waiting = ahead.filter((stream) => isPaused(stream) || held.has(stream.id)).length;
    return { goingOn: ahead.length - waiting, waiting };
  });
}

export async function giveOrderToDrain(
  app: Pick<Application, "store" | "clock" | "ids" | "policy">,
  scope: ScopeOfOrder,
  streams: readonly StreamId[],
): Promise<AnswerToDrain> {
  const answer = await giveOrderToHoldBack(app, scope, { kind: "drain", streams });
  if (answer.kind === "refused") return answer;
  return { ...answer, streams: await countStreamsUnderOrders(app, scope) };
}
