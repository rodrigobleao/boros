import type { ProjectConfig, Workspaces } from "@boros/application";
import type { CommitId, StreamId } from "@boros/kernel";

export const ROUND_OWED = { kind: "round_owed" } as const;

type OrderForStream = (
  boros: Workspaces,
  project: ProjectConfig,
  stream: StreamId,
  verified: CommitId,
) => Promise<{ readonly kind: string }>;

export const putOnTop: OrderForStream = (boros, ...order) => boros.putOnTopOfTrunk(...order);
export const letIn: OrderForStream = (boros, ...order) => boros.integrate(...order);
export const letInOnceFilesPassed: OrderForStream = (boros, ...order) =>
  boros.integrate(...order, ROUND_OWED);

export const ORDERS_INTO_TRUNK = [
  { order: "to put it on top of the trunk", give: putOnTop },
  { order: "to let it in", give: letIn },
  { order: "to let it in unless a round is owed", give: letInOnceFilesPassed },
];

export const sayRefused = (stream: StreamId, on: CommitId) =>
  new Error(
    `The stream ${stream} stands on the commit ${on} of another stream that is not in the trunk, so it was neither let into the trunk nor put on top of it.`,
  );
