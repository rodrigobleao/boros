import { StreamIdSchema } from "../shared/ids.ts";
import { AfterSchema, EvidenceSchema } from "./plan.ts";
import { TierSchema } from "./risk.ts";

export const requestFields = {
  evidence: EvidenceSchema.optional(),
  autonomy: TierSchema.optional(),
  corrects: StreamIdSchema.optional(),
  after: AfterSchema.optional(),
  replaces: StreamIdSchema.optional(),
};
