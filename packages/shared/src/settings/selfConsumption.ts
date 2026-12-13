import { z } from "zod";
import { RISK_LEVELS, Risk } from "./common";

/** Whether boros starts cards by itself, without anyone typing eat (boros#78). */
export const SELF_CONSUMPTION_MODES = ["off", "on"] as const;
export const SelfConsumptionMode = z.enum(SELF_CONSUMPTION_MODES);
export type SelfConsumptionMode = z.infer<typeof SelfConsumptionMode>;

const DEFAULT_ELIGIBLE_RISKS: Risk[] = [...RISK_LEVELS];

/**
 * `selfConsumption` (boros#78): with `mode` on, the heart starts the dispatchable cards whose risk is in
 * `eligibleRisks` by itself, using the whole quota window. It replaces `alwaysFeasting`; an older settings file's
 * `alwaysFeasting.enabled` loads as the mode (settings/migrate.ts). Every field has a default, so a settings file
 * written before the section existed still loads.
 */
export const selfConsumptionSection = z
  .object({
    mode: SelfConsumptionMode.default("on"),
    eligibleRisks: z.array(Risk).default(DEFAULT_ELIGIBLE_RISKS),
  })
  .default({ mode: "on", eligibleRisks: DEFAULT_ELIGIBLE_RISKS });
