import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { LOOKS_FILE } from "./constants.ts";
import { idOfStart } from "./ended-processes.ts";
import { readJson, writeWhole } from "./job-files.ts";
import { type LookAtJob, LookAtJobSchema } from "./looks-at-job.ts";

const LooksOfStartSchema = z.object({ start: z.string(), looks: z.array(LookAtJobSchema) });
export type LooksOfStart = z.infer<typeof LooksOfStartSchema>;

export function looksKeptInFolder(dir: string): LooksOfStart[] {
  return z.array(LooksOfStartSchema).parse(readJson(join(dir, LOOKS_FILE)) ?? []);
}

function looksKeptOfStart(dir: string, start: string): readonly LookAtJob[] {
  return looksKeptInFolder(dir).find((kept) => kept.start === start)?.looks ?? [];
}

function answerThoughFolderRefuses<Answer>(answer: Answer, changeLooksKept: () => void): Answer {
  try {
    changeLooksKept();
    return answer;
  } catch {
    // why: the looks only explain an answer, and a file that cannot be read or written would leave a living job unwatched; held by "is answered as ever when the file of its looks cannot be read or written"
    return answer;
  }
}

export function looksKeptOfStartIfReadable(dir: string, start: string): readonly LookAtJob[] {
  const looks: LookAtJob[] = [];
  return answerThoughFolderRefuses(looks, () => void looks.push(...looksKeptOfStart(dir, start)));
}

function keepLooksOfStart(dir: string, start: string, looks: readonly LookAtJob[]): void {
  const others = looksKeptInFolder(dir).filter((kept) => kept.start !== start);
  writeWhole(join(dir, LOOKS_FILE), [...others, { start, looks }]);
}

function forgetLooksOfStart(dir: string, start: string): void {
  const kept = looksKeptInFolder(dir);
  const others = kept.filter((one) => one.start !== start);
  if (others.length === kept.length) return;
  if (others.length > 0) writeWhole(join(dir, LOOKS_FILE), others);
  else rmSync(join(dir, LOOKS_FILE));
}

export function answerWithLooksKept<Answer>(
  answer: Answer,
  dir: string,
  looks: readonly LookAtJob[],
): Answer {
  return answerThoughFolderRefuses(answer, () => {
    keepLooksOfStart(dir, idOfStart(dir), looks);
  });
}

export function answerWithLooksKeptOnce<Answer>(
  answer: Answer,
  dir: string,
  looks: readonly LookAtJob[],
): Answer {
  return answerThoughFolderRefuses(answer, () => {
    const start = idOfStart(dir);
    if (looks.length > 0 && looksKeptOfStart(dir, start).length === 0) keepLooksOfStart(dir, start, looks);
  });
}

export function answerWithLooksForgotten<Answer>(answer: Answer, dir: string): Answer {
  return answerThoughFolderRefuses(answer, () => forgetLooksOfStart(dir, idOfStart(dir)));
}
