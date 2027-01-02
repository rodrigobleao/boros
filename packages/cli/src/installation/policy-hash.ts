import { createHash } from "node:crypto";
import { POLICY_HASH_CHARS, type Policy, type PolicyHash, PolicyHashSchema } from "@boros/kernel";
import { z } from "zod";

const KeyedSchema = z.record(z.string(), z.unknown());

function sortKeysOfOneObject(_key: string, written: unknown): unknown {
  const keyed = KeyedSchema.safeParse(written);
  if (!keyed.success) return written;
  const keys = Object.keys(keyed.data).toSorted();
  return Object.fromEntries(keys.map((key) => [key, keyed.data[key]]));
}

export function policyHashOf({ streamsEnteringTogether, ...others }: Policy): PolicyHash {
  // why: each run records the hash, and one that enters alone keeps the log it had before the key; held by "is the one that a policy had before streams could enter together, until two may"
  const policy = streamsEnteringTogether === 1 ? others : { ...others, streamsEnteringTogether };
  const sorted = JSON.stringify(policy, sortKeysOfOneObject);
  const digest = createHash("sha256").update(sorted).digest("hex");
  return PolicyHashSchema.parse(digest.slice(0, POLICY_HASH_CHARS));
}
