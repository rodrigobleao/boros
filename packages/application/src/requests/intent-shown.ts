import { z } from "zod";
import { clipTo } from "../agent/ask-runtime.ts";

// why: an intent holds a whole issue with its comments, and a line, a list or a message is not the place to read it: the log keeps it whole; held by "is cut where it is shown, with a mark, and is whole in the log"
export const MAX_INTENT_SHOWN_CHARS = 2_000;

export const IntentShownSchema = z.string().min(1).max(MAX_INTENT_SHOWN_CHARS);

export function cutIntentToShow(intent: string): string {
  return clipTo(intent, MAX_INTENT_SHOWN_CHARS);
}
