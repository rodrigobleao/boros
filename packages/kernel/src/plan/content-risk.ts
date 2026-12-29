import { z } from "zod";
import type { TierSchema } from "./risk.ts";

export const CONTENT_RISK_KINDS = [
  "removes-validation",
  "authentication",
  "cryptography",
  "outside-call",
] as const;
const ContentRiskKindSchema = z.enum(CONTENT_RISK_KINDS);
export type ContentRiskKind = z.infer<typeof ContentRiskKindSchema>;

const SAID_OF_EACH_CONTENT_RISK: Readonly<Record<ContentRiskKind, string>> = {
  "removes-validation": "it takes away a check of what comes in",
  authentication: "it changes how someone is known and let in",
  cryptography: "it changes how a secret is made or compared",
  "outside-call": "it calls a program or a machine outside",
};

export function contentRisksSchemaOf(pathSchema: z.ZodString) {
  return z
    .array(z.object({ kind: ContentRiskKindSchema, firstPath: pathSchema }).readonly())
    .max(CONTENT_RISK_KINDS.length)
    .readonly();
}

export function contentRuleSchemaOf(tierSchema: typeof TierSchema) {
  return z.strictObject({
    tier: tierSchema.default("T2"),
    kinds: z
      .array(ContentRiskKindSchema)
      .max(CONTENT_RISK_KINDS.length)
      .default([...CONTENT_RISK_KINDS]),
  });
}

export function describeContentRisk(seen: {
  readonly kind: ContentRiskKind;
  readonly firstPath: string;
}): string {
  return `Its content shows ${seen.kind}, first in ${seen.firstPath}: ${SAID_OF_EACH_CONTENT_RISK[seen.kind]}.`;
}
