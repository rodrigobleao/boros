import { z } from "zod";
import { AiCapabilities, AiEntry, AuthKind, Risk, Role, RuntimeId } from "./settings";

/** Whether an AI can take work now, in the same words for every vendor. */
export const AiHealth = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ok") }),
  /** Resting after its quota ran out (or another availability failure); `until` is when it may work again. */
  z.object({ state: z.literal("rateLimited"), until: z.string() }),
  z.object({ state: z.literal("unreachable") }),
  z.object({ state: z.literal("notInstalled") }),
]);
export type AiHealth = z.infer<typeof AiHealth>;

/** One quota window of the AI's plan; nulls when the runtime did not say. */
export const AiQuotaWindow = z.object({
  usedPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
});
export type AiQuotaWindow = z.infer<typeof AiQuotaWindow>;

export const AiListEntry = z.object({
  id: z.string(),
  runtime: RuntimeId,
  model: z.string(),
  family: z.string(),
  authKind: AuthKind,
  roles: z.array(Role),
  riskCeiling: Risk,
  capabilities: AiCapabilities,
  health: AiHealth,
  quota: z.object({ session: AiQuotaWindow, weekly: AiQuotaWindow }),
});
export type AiListEntry = z.infer<typeof AiListEntry>;

/** An installed runtime whose models can be added without a key. */
export const AddableRuntime = z.object({
  runtime: RuntimeId,
  authKind: AuthKind,
  models: z.array(z.string()),
});
export type AddableRuntime = z.infer<typeof AddableRuntime>;

/** GET /api/ai-list */
export const AiListView = z.object({
  entries: z.array(AiListEntry),
  addable: z.array(AddableRuntime),
});
export type AiListView = z.infer<typeof AiListView>;

/** POST /api/ai-list/preview: the list as the user is editing it. */
export const AiPreviewRequest = z.object({ ais: z.array(AiEntry).min(1) });
export type AiPreviewRequest = z.infer<typeof AiPreviewRequest>;

/** Who takes a role at a risk: the first eligible entry and the ones after it. */
export const AiChain = z.object({
  role: Role,
  risk: Risk,
  /** Ids of the eligible entries in list order: the first is who takes it, the others are the fallback. */
  chain: z.array(z.string()),
});
export type AiChain = z.infer<typeof AiChain>;

export const AI_BLOCK_REASONS = ["capability", "isolation"] as const;

/** A role an entry cannot take, whatever its roles say. */
export const AiBlockedRole = z.object({
  id: z.string(),
  role: Role,
  reason: z.enum(AI_BLOCK_REASONS),
  /** Plain words for the user. */
  detail: z.string(),
});
export type AiBlockedRole = z.infer<typeof AiBlockedRole>;

/** A role with no eligible entry for these risks. */
export const AiUncovered = z.object({ role: Role, risks: z.array(Risk) });
export type AiUncovered = z.infer<typeof AiUncovered>;

export const AiPreview = z.object({
  chains: z.array(AiChain),
  blocked: z.array(AiBlockedRole),
  uncovered: z.array(AiUncovered),
});
export type AiPreview = z.infer<typeof AiPreview>;
