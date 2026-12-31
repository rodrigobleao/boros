import { z } from "zod";
import { MAX_LINES_WITH_UNNOTICED_CHANGES } from "../plan/unnoticed.ts";

const MIN_SHORT_MEND_LINES = 0;
const DEFAULT_SHORT_MEND_LINES = 5;

export const ShortMendLinesSchema = z
  .int()
  .min(MIN_SHORT_MEND_LINES)
  .max(MAX_LINES_WITH_UNNOTICED_CHANGES)
  .default(DEFAULT_SHORT_MEND_LINES);
