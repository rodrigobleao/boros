import {
  type Application,
  describeRedTrunkToOwner,
  describeWaitForRedTrunk,
  listRedTrunksOf,
  type RedTrunk,
} from "@boros/application";
import type { StreamId, StreamState } from "@boros/kernel";

export async function describeRedTrunksForStatus(
  app: Pick<Application, "store" | "projects">,
): Promise<string[]> {
  const redTrunks = await Promise.all(app.projects.all().map((project) => listRedTrunksOf(app, project)));
  return redTrunks.flat().map(describeRedTrunkToOwner);
}

export function describeWaitForTrunk(
  id: StreamId,
  state: StreamState,
  redTrunks: readonly RedTrunk[],
): string | undefined {
  const red = redTrunks.find(({ streams }) => streams.includes(id));
  if (red === undefined) return undefined;
  const waiting = describeWaitForRedTrunk(red);
  if (state.status !== "verifying") return waiting;
  return `${waiting}, step ${state.step + 1} of ${state.plan.length}, attempt ${state.attempt}`;
}
