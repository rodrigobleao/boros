import { type Instant, InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { z } from "zod";
import type { Application, Awaitable } from "../ports.ts";
import { KINDS_OF_TROUBLE, MAX_TROUBLE_CHARS, type SubjectOfTrouble } from "./troubles.ts";

// why: a fault that names a new thing each time would fill the store; held by "keeps the newest troubles when there are more than it holds, the same when the oldest is written again"
export const MAX_OPEN_TROUBLES = 50;

export const ENDED_TROUBLE_SHOWN_MS = MS_PER_DAY;

export const OpenTroubleSchema = z
  .object({
    kind: z.enum(KINDS_OF_TROUBLE),
    about: z.string(),
    words: z.string().max(MAX_TROUBLE_CHARS),
    since: InstantSchema,
  })
  .readonly();
export type OpenTrouble = z.infer<typeof OpenTroubleSchema>;

export type WordsOfTrouble = Pick<OpenTrouble, "words" | "since">;

export interface OpenTroubleKeeper {
  replaceOpenTroubles(subject: SubjectOfTrouble, wrong: readonly WordsOfTrouble[]): Awaitable<void>;
  dropOpenTroubles(): Awaitable<void>;
  openTroubles(): Awaitable<OpenTrouble[]>;
}

export function isTroubleStillShown({ kind, since }: OpenTrouble, now: Instant): boolean {
  return kind === "lasting" || now - since < ENDED_TROUBLE_SHOWN_MS;
}

export async function listTroublesToShow(app: Pick<Application, "store" | "clock">): Promise<OpenTrouble[]> {
  const open = await app.store.transaction((tx) => tx.openTroubles());
  const now = app.clock.now();
  return open.filter((trouble) => isTroubleStillShown(trouble, now));
}
