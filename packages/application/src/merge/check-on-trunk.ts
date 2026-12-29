import {
  CommitIdSchema,
  EffectIdSchema,
  GateNameSchema,
  InstantSchema,
  MAX_GATE_DETAIL_CHARS,
  OrganizationIdSchema,
  ProjectIdSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import type { PendingEffect, WorkTransaction } from "../ports.ts";

const ToldOfTrunkSchema = z.object({ streams: z.array(StreamIdSchema), detail: z.string() });
export type ToldOfTrunk = z.infer<typeof ToldOfTrunkSchema>;

const askedOfTrunk = {
  organization: OrganizationIdSchema,
  project: ProjectIdSchema,
  trunk: CommitIdSchema,
  gate: GateNameSchema,
  timesAsked: z.number().int().positive(),
  waiting: z.array(EffectIdSchema).readonly(),
  returned: z.array(EffectIdSchema).readonly(),
  told: ToldOfTrunkSchema.optional(),
};

const RedCheckSchema = z
  .object({
    kind: z.literal("red"),
    ...askedOfTrunk,
    foundAt: InstantSchema,
    askedAt: InstantSchema,
    printed: z.string().max(MAX_GATE_DETAIL_CHARS),
  })
  .readonly();
export type RedCheck = z.infer<typeof RedCheckSchema>;

const PassedCheckSchema = z.object({ kind: z.literal("passed"), ...askedOfTrunk }).readonly();

export const CheckOnTrunkSchema = z.discriminatedUnion("kind", [RedCheckSchema, PassedCheckSchema]);
export type CheckOnTrunk = z.infer<typeof CheckOnTrunkSchema>;

export type NameOfCheckOnTrunk = Pick<CheckOnTrunk, "trunk" | "gate">;

export function isCheckNamed(check: CheckOnTrunk, { trunk, gate }: NameOfCheckOnTrunk): boolean {
  return check.trunk === trunk && check.gate === gate;
}

export function findCheckNamed(
  checks: readonly CheckOnTrunk[],
  name: NameOfCheckOnTrunk,
): CheckOnTrunk | undefined {
  return checks.find((check) => isCheckNamed(check, name));
}

export function isRedCheck(check: CheckOnTrunk): check is RedCheck {
  return check.kind === "red";
}

export type StreamsAwayForTrunk = {
  readonly waiting: ReadonlySet<StreamId>;
  readonly returned: ReadonlySet<StreamId>;
};

export async function findStreamsAwayForTrunk(
  tx: Pick<WorkTransaction, "checksOnTrunkOf">,
  pending: readonly PendingEffect[],
): Promise<StreamsAwayForTrunk> {
  const [waiting, returned] = [new Set<StreamId>(), new Set<StreamId>()];
  for (const { id, stream, origin } of pending) {
    const checks = await tx.checksOnTrunkOf(origin);
    if (checks.some((check) => check.waiting.includes(id))) waiting.add(stream);
    if (checks.some((check) => check.returned.includes(id))) returned.add(stream);
  }
  return { waiting, returned };
}
