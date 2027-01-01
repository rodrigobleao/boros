import type { StreamId } from "@boros/kernel";
import type { EffectRef } from "../agent/run-contract.ts";
import type { UnderWay, Work } from "../ports.ts";
import { nameOfWork } from "./work-outside.ts";

export function leaveOutWork(listed: readonly Work[], work: Work): Work[] {
  return listed.filter((each) => nameOfWork(each) !== nameOfWork(work));
}

export async function pickRunsOfStreamFromList(
  this: Pick<UnderWay, "list">,
  stream: StreamId,
): Promise<EffectRef[]> {
  const listed = await this.list();
  return listed.filter(({ kind, ref }) => kind === "run" && ref.stream === stream).map(({ ref }) => ref);
}
