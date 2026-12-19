import { z } from "zod";
import { Effort, Risk, Role, RuntimeId, Tier } from "./common";
import { aiId, envName, httpsBase } from "./fields";

/** How an AI is paid for: a plan's quota, an API key (through the heart's proxy), or a model run on this Mac. */
export const AUTH_KINDS = ["subscription", "apiKey", "local"] as const;
export const AuthKind = z.enum(AUTH_KINDS);
export type AuthKind = z.infer<typeof AuthKind>;

/** What an AI can do (ADR 0031): routing only gives a role to an entry that has what the role needs. */
export const AiCapabilities = z.object({
  /** Calls tools in an agent loop (reads and edits files, runs commands). */
  toolUse: z.boolean(),
  /** The model's context window, in tokens. */
  contextWindow: z.number().int().positive(),
  /** Thinks before it answers. */
  reasoning: z.boolean(),
  /** Its runtime runs every command inside boros's sandbox policy. */
  sandbox: z.boolean(),
  /** Can search and read the web. */
  web: z.boolean(),
  /** Its runtime can resume a session after a restart. */
  resume: z.boolean(),
});
export type AiCapabilities = z.infer<typeof AiCapabilities>;
export type Capability = keyof AiCapabilities;

/** Executors change files and run commands: they need tool use and the sandbox. Other roles need nothing more. */
export const ROLE_CAPABILITIES: Record<Role, readonly Exclude<Capability, "contextWindow">[]> = {
  head: [],
  interview: [],
  planning: [],
  fang: ["toolUse", "sandbox"],
  chew: [],
  handoff: ["toolUse", "sandbox"],
  mechanical: [],
  judge: [],
  rescue: ["toolUse", "sandbox"],
  scope: [],
  operator: [],
};

/** Roles whose sessions execute a card's work: their runtime must also pass the isolation test (ADR 0003). */
export const EXECUTOR_ROLES: readonly Role[] = ["fang", "handoff", "rescue"];

/**
 * Where an `apiKey` entry's model is served (HEART-57). The runtime never gets the key: it gets the heart's loopback
 * proxy URL in `urlEnv` and a per-session token in `tokenEnv`, and the proxy swaps the token for the key from the
 * macOS Keychain (`boros key set <id>`) and forwards to `baseUrl` only.
 */
export const ApiEndpoint = z.object({
  /** The provider's base URL (`https://api.anthropic.com`); request paths are appended to it. */
  baseUrl: httpsBase,
  /** The variable the runtime reads its base URL from (`ANTHROPIC_BASE_URL`). */
  urlEnv: envName,
  /** The variable the runtime reads its API key from (`ANTHROPIC_API_KEY`): it holds the session's token. */
  tokenEnv: envName,
});
export type ApiEndpoint = z.infer<typeof ApiEndpoint>;

/**
 * One AI of the catalogue (ADR 0056): a model on a runtime and what it can do. Which roles it plays, for which
 * risks and in which order, is the routing matrix's (`routing.matrix`).
 */
export const AiEntry = z.object({
  id: aiId,
  runtime: RuntimeId,
  /** The model as the runtime names it (an alias or a full id). */
  model: z.string().trim().min(1),
  /** Who made the model (anthropic, openai…): a review goes to another family than the author's when it can. */
  family: z.string().trim().min(1),
  authKind: AuthKind,
  capabilities: AiCapabilities,
  /** How hard the model thinks; absent = the runtime's default. Ignored by runtimes without effort support. */
  effort: Effort.optional(),
  /** The runtime's tier this model stands for, as sessions show it; absent = the tier that names the model. */
  tier: Tier.optional(),
  /** Required for `apiKey` entries: the endpoint the heart's key proxy forwards to. */
  endpoint: ApiEndpoint.optional(),
});
export type AiEntry = z.infer<typeof AiEntry>;

/**
 * An entry of the ordered AI list of ADR 0031 (before the matrix): the roles it played and the highest risk it was
 * trusted with. Still accepted in settings files and patches, and converted to the matrix on load.
 */
export const LegacyAiEntry = AiEntry.extend({ roles: z.array(Role), riskCeiling: Risk });
export type LegacyAiEntry = z.infer<typeof LegacyAiEntry>;

/** The capabilities a role needs that an entry lacks. */
export function missingCapabilities(entry: Pick<AiEntry, "capabilities">, role: Role): Capability[] {
  return ROLE_CAPABILITIES[role].filter((c) => !entry.capabilities[c]);
}

/**
 * `ais`: the AI catalogue (ADR 0056), every AI routing may use. The old ordered list (ADR 0031) and the older `roles`
 * matrix are converted to the catalogue and `routing.matrix` on load.
 */
export const aisSection = z
  .array(AiEntry)
  .min(1)
  .refine((list) => new Set(list.map((e) => e.id)).size === list.length, "AI ids must be unique")
  .refine(
    (list) => list.every((e) => e.authKind !== "apiKey" || e.endpoint !== undefined),
    "an apiKey AI needs an endpoint (baseUrl, urlEnv, tokenEnv)",
  );
