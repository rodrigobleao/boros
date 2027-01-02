import { type Instant, InstantSchema, type Policy, streamsHeldByDrains } from "@boros/kernel";
import { leaveOutEventsBesideWork } from "../log/events-left-out.ts";
import { logOf } from "../log/log.ts";
import { hasStreamStarted, readEachLogOnce } from "../log/named-streams.ts";
import { readOpenStreams } from "../log/open-streams.ts";
import type { Application, Origin, WorkTransaction } from "../ports.ts";
import { nameProjectWithOrganization, originOfProject } from "../project/origin-of-project.ts";
import type { ScopeOfOrder } from "./order-to-hold-back.ts";
import { hasWorkAhead, readReachOfNames } from "./streams-held-by-orders.ts";
import type { StandingDrain } from "./what-holds-back.ts";

export type WorkUnderDrain = { readonly isOver: boolean; readonly streamsWaiting: number };

export function isOriginInScope(scope: ScopeOfOrder, origin: Origin): boolean {
  if (scope.kind === "installation") return true;
  return nameProjectWithOrganization(scope.origin) === nameProjectWithOrganization(origin);
}

export async function readWorkUnderDrain(
  tx: Pick<WorkTransaction, "openStreams" | "eventsOf">,
  { scope, streams: names }: StandingDrain,
  policy: Policy,
): Promise<WorkUnderDrain> {
  const ahead = (await readOpenStreams(tx)).filter(
    (stream) => isOriginInScope(scope, stream.origin) && hasWorkAhead(stream, policy),
  );
  const mayBeHeld = ahead.map(({ id, history }) => ({ id, hasStarted: hasStreamStarted(history) }));
  const waiting = streamsHeldByDrains(mayBeHeld, [await readReachOfNames(names, readEachLogOnce(tx))]);
  return { isOver: waiting.length === ahead.length, streamsWaiting: waiting.length };
}

export async function findWhenLastWorkEnded(
  tx: Pick<WorkTransaction, "eventsOf" | "streamsOf">,
  { projects }: Pick<Application, "projects">,
  { scope, since, streams: names }: StandingDrain,
): Promise<Instant> {
  const reached = await readReachOfNames(names, readEachLogOnce(tx));
  const origins = scope.kind === "installation" ? projects.all().map(originOfProject) : [scope.origin];
  let endedAtMs: number = since;
  for (const origin of origins) {
    for (const stream of await tx.streamsOf(origin)) {
      const { history } = await logOf(tx, stream);
      if (reached.has(stream) || hasStreamStarted(history))
        endedAtMs = Math.max(
          endedAtMs,
          ...leaveOutEventsBesideWork(history).map(({ meta }) => meta.occurredAt),
        );
    }
  }
  return InstantSchema.parse(endedAtMs);
}
