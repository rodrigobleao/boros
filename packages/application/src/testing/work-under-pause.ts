import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import type { Work } from "../ports.ts";
import { TEST_PROJECT, type TestApplication } from "./fakes.ts";
import { leaveRunAskedByDeadProcess } from "./stopped-queues.ts";

export async function runLeftUnderWay(app: TestApplication): Promise<Work> {
  await leaveRunAskedByDeadProcess(app);
  const [pending] = await app.store.transaction((tx) => tx.pendingEffects());
  if (!pending) throw new Error("No run was asked.");
  const work: Work = { kind: "run", ref: { stream: pending.stream, id: pending.id } };
  app.world.left.push(work);
  return work;
}

export function readingLeftUnderWay({ world }: TestApplication): void {
  const ref = { stream: StreamIdSchema.parse(TEST_PROJECT.id), id: EffectIdSchema.parse("propose-5-1") };
  world.left.push({ kind: "run", ref });
}
