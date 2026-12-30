import {
  type Application,
  describeWaitForRedTrunk,
  listRedTrunksOf,
  type RedTrunk,
} from "@boros/application";
import { areBothRoundsAwaited, type StreamId, type StreamState } from "@boros/kernel";

export async function listRedTrunksOfEveryProject(
  app: Pick<Application, "store" | "projects">,
): Promise<RedTrunk[]> {
  const redTrunks = await Promise.all(app.projects.all().map((project) => listRedTrunksOf(app, project)));
  return redTrunks.flat();
}

export function describeWaitForTrunk(
  id: StreamId,
  state: StreamState,
  redTrunks: readonly RedTrunk[],
): string | undefined {
  const red = redTrunks.find(({ streams }) => streams.includes(id));
  if (red === undefined) return undefined;
  const waiting = describeWaitForRedTrunk(red);
  if (areBothRoundsAwaited(state)) return `${waiting}, and for its last gates before the trunk`;
  if (state.status !== "verifying") return waiting;
  return `${waiting}, step ${state.step + 1} of ${state.plan.length}, attempt ${state.attempt}`;
}
