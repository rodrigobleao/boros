import { z } from "zod";

export const POLICY_HASH_CHARS = 16;

export const PolicyHashSchema = z
  .string()
  .length(POLICY_HASH_CHARS)
  .regex(/^[0-9a-f]+$/)
  .brand<"PolicyHash">();
export type PolicyHash = z.infer<typeof PolicyHashSchema>;
