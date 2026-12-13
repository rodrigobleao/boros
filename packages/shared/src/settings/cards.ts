import { z } from "zod";
import { ratio } from "./fields";

/** `cards`: a card's token budget and when it alerts. */
export const cardsSection = z.object({
  defaultTokenBudget: z.number().int().positive(),
  budgetAlert: ratio,
  // `stallMinutes` moved to supervision.stallMinutes (HEART-122); an older file's value is migrated on load.
});
