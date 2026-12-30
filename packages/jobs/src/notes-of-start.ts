import { join } from "node:path";
import { z } from "zod";
import { NOTES_OF_START_FILE, OUTPUT_FILE } from "./constants.ts";
import { readJson, writeWhole } from "./job-files.ts";
import { countBytesOfFile } from "./output-end.ts";

const NotesOfStartSchema = z.object({
  start: z.string(),
  outputStartsAtByte: z.number(),
  sharedStop: z.string().optional(),
  pid: z.number().optional(),
});
type NotesOfStart = z.infer<typeof NotesOfStartSchema>;

export function noteStartAboutToSpawn(
  dir: string,
  start: string,
  sharedStop: string | undefined,
): NotesOfStart {
  const outputStartsAtByte = countBytesOfFile(join(dir, OUTPUT_FILE)) ?? 0;
  const notes = { start, outputStartsAtByte, sharedStop };
  writeWhole(join(dir, NOTES_OF_START_FILE), notes);
  return notes;
}

export function notesOfStart(dir: string, start: string): NotesOfStart | undefined {
  const notes = NotesOfStartSchema.optional().parse(readJson(join(dir, NOTES_OF_START_FILE)));
  return notes?.start === start ? notes : undefined;
}

export function noteProcessOfStart(dir: string, notes: NotesOfStart, pid: number | undefined): void {
  writeWhole(join(dir, NOTES_OF_START_FILE), { ...notes, pid });
}
