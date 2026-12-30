import { z } from "zod";
import { StreamIdSchema } from "../shared/ids.ts";
import type { PassThatSettlesRefusal } from "./movement.ts";

export const WhyTriedNowSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("wait_over") }),
  z.object({ kind: z.literal("gone_on_trunk") }),
  z.object({ kind: z.literal("gone_on_stream"), stream: StreamIdSchema }),
]);
export type WhyTriedNow = z.infer<typeof WhyTriedNowSchema>;

export const OutsideTrySchema = z.object({
  number: z.number().int().positive(),
  because: WhyTriedNowSchema,
  asksAgain: z.enum(["gates", "run"]),
});
export type OutsideTry = z.infer<typeof OutsideTrySchema>;

type GateInPart = { readonly gate: string; readonly refusedBy: PassThatSettlesRefusal };

export type StandingCause = GateInPart & { readonly why: string };

export type OutsideTries = { readonly made: number; readonly standing: readonly StandingCause[] };

export const NO_OUTSIDE_TRIES: OutsideTries = { made: 0, standing: [] };

export function countOutsideTriesAnew({ standing }: OutsideTries): OutsideTries {
  return { made: 0, standing };
}

function isSameGateInPart(one: GateInPart, other: GateInPart): boolean {
  return one.gate === other.gate && one.refusedBy === other.refusedBy;
}

export function findStandingCause(
  { standing }: OutsideTries,
  refusal: GateInPart,
): StandingCause | undefined {
  return standing.find((cause) => isSameGateInPart(cause, refusal));
}

export function rememberStandingCause(
  standing: readonly StandingCause[],
  cause: StandingCause,
): readonly StandingCause[] {
  return [...standing.filter((earlier) => !isSameGateInPart(earlier, cause)), cause];
}

export function outsideTriesAfterPass(
  { made, standing }: OutsideTries,
  passed: PassThatSettlesRefusal,
): OutsideTries {
  return { made, standing: standing.filter(({ refusedBy }) => refusedBy !== passed) };
}
