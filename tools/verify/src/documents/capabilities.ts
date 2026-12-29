import { parse } from "yaml";
import { z } from "zod";
import { CAPABILITIES_PATH } from "../constants.ts";
import type { Finding } from "../finding.ts";

const identity = { id: z.string().min(1), capability: z.string().min(1) };

/**
 * One line of the capability contract: something boros 0.4 does, and what happens to it in 0.5.
 * A capability that changes shape must say what it becomes. One that goes away must say why and
 * what stands in its place, so nothing is dropped in silence.
 */
const CapabilitySchema = z.discriminatedUnion("status", [
  z.object({ ...identity, status: z.literal("kept") }),
  z.object({ ...identity, status: z.literal("reshaped"), becomes: z.string().min(1) }),
  z.object({
    ...identity,
    status: z.literal("removed"),
    reason: z.string().min(1),
    insteadOf: z.string().min(1),
  }),
]);

const ContractSchema = z.object({ capabilities: z.array(CapabilitySchema).min(1) });

function repeated(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const again = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) again.add(id);
    seen.add(id);
  }
  return [...again];
}

function parseYaml(text: string): { document: unknown } | { syntaxError: string } {
  try {
    return { document: parse(text) };
  } catch (error) {
    return { syntaxError: error instanceof Error ? error.message : String(error) };
  }
}

export function capabilityFindings(contractYaml: string): Finding[] {
  const parsed = parseYaml(contractYaml);
  if ("syntaxError" in parsed) {
    return [
      {
        rule: "boros/capability-contract",
        where: CAPABILITIES_PATH,
        problem: `The file is not valid YAML: ${parsed.syntaxError}`,
        fix: "Fix the syntax at the line the message points to.",
      },
    ];
  }
  const contract = ContractSchema.safeParse(parsed.document);
  if (!contract.success) {
    return contract.error.issues.map((issue) => ({
      rule: "boros/capability-contract",
      where: `${CAPABILITIES_PATH} at ${issue.path.join(".") || "the top level"}`,
      problem: issue.message,
      fix: "Every capability needs an id, a description and a status. Reshaped needs `becomes`. Removed needs `reason` and `insteadOf`.",
    }));
  }
  return repeated(contract.data.capabilities.map((capability) => capability.id)).map((id) => ({
    rule: "boros/capability-contract",
    where: CAPABILITIES_PATH,
    problem: `The id ${id} appears more than once.`,
    fix: "Give each capability its own id.",
  }));
}
