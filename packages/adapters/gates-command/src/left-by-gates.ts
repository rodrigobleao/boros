import { relative, sep } from "node:path";
import { type EffectRef, type LeftByWork, takeLostStartFromJob } from "@boros/application";
import { isEndOfOutputCut, type LeftByEndedJob } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";

export function nameRoundOfFolder(evidenceDir: string, folder: string): EffectRef[] {
  const [streamName, roundName] = relative(evidenceDir, folder).split(sep);
  const stream = StreamIdSchema.safeParse(streamName);
  const id = EffectIdSchema.safeParse(roundName);
  return stream.success && id.success ? [{ stream: stream.data, id: id.data }] : [];
}

export function tellWhatGateLeft(evidenceDir: string, left: LeftByEndedJob): LeftByWork[] {
  const { folder } = left;
  if (left.kind === "failed")
    return [{ kind: "failed", why: `What ended gates left in ${folder} may still be running: ${left.why}` }];
  const start = `${relative(evidenceDir, folder)}:${left.start}`;
  const fact =
    left.kind === "ended"
      ? { kind: left.kind, count: left.count }
      : { kind: left.kind, lost: takeLostStartFromJob(left.lost, isEndOfOutputCut(left.lost)) };
  return nameRoundOfFolder(evidenceDir, folder).map((ref) => ({
    ...fact,
    work: { kind: "gates", ref },
    start,
  }));
}
