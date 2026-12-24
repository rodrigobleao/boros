import { EffectSchema, StreamCommandSchema, StreamEventSchema } from "@boros/kernel";
import { KEPT_LOG_DIR, READER_OF_STORED_ROWS_PATH } from "../constants.ts";
import type { Finding } from "../finding.ts";

export type KindsOfTheLog = Readonly<{
  events: readonly string[];
  commands: readonly string[];
  effects: readonly string[];
}>;

type RecordedLineTouched = Readonly<{ path: string; removed: boolean }>;

const RULE = "boros/kept-log";
const START_OF_A_FILE_IN_A_PATCH = "\ndiff --git ";
const PATH_BEFORE_THE_CHANGE = "--- a/";
const MOVED_FROM = "rename from ";
const AFTER_A_REMOVAL = "+++ /dev/null";
const RECORDED_LINE_ENDING = ".json";

const FIX_OF_A_TOUCHED_LINE = `Put the file back as it was. If the reader no longer takes it, mend the reader in ${READER_OF_STORED_ROWS_PATH}, never the line, and record a new shape in a new file beside it.`;

const WHAT_A_RECORDED_LINE_HOLDS = {
  events: 'one event as the store keeps it, { "meta": ..., "body": ... }',
  commands: "one command as StreamCommandSchema reads it",
  effects: "one effect as the store keeps it",
} as const;

const NAME_OF_EACH_KIND = { events: "event", commands: "command", effects: "effect" } as const;

const FOLDERS_OF_RECORDED_LINES = ["events", "commands", "effects"] as const;

export function kindsOfTheLog(): KindsOfTheLog {
  return {
    events: StreamEventSchema.options.map((option) => option.shape.type.value),
    commands: StreamCommandSchema.options.map((option) => option.shape.type.value),
    effects: EffectSchema.options.map((option) => option.shape.kind.value),
  };
}

function hasRecordedLineOfKind(paths: readonly string[], folder: keyof KindsOfTheLog, kind: string): boolean {
  const start = `${KEPT_LOG_DIR}/${folder}/${kind}.`;
  return paths.some((path) => path.startsWith(start) && path.endsWith(RECORDED_LINE_ENDING));
}

function kindsWithoutRecordedLineFindings(kinds: KindsOfTheLog, paths: readonly string[]): Finding[] {
  return FOLDERS_OF_RECORDED_LINES.flatMap((folder) =>
    kinds[folder]
      .filter((kind) => !hasRecordedLineOfKind(paths, folder, kind))
      .map((kind) => ({
        rule: RULE,
        where: `${KEPT_LOG_DIR}/${folder}`,
        problem: `The ${NAME_OF_EACH_KIND[folder]} ${kind} has no recorded line. Without one, nothing holds a later change of its schema to what boros writes today.`,
        fix: `Add ${KEPT_LOG_DIR}/${folder}/${kind}.<what it shows>.json: ${WHAT_A_RECORDED_LINE_HOLDS[folder]}, with plain values made up for it.`,
      })),
  );
}

function recordedLineTouchedInPart(part: string): RecordedLineTouched | undefined {
  const rows = part.split("\n");
  const moved = rows.find((row) => row.startsWith(MOVED_FROM))?.slice(MOVED_FROM.length);
  const before = rows.find((row) => row.startsWith(PATH_BEFORE_THE_CHANGE));
  const path = moved ?? before?.slice(PATH_BEFORE_THE_CHANGE.length);
  if (path === undefined || !path.startsWith(`${KEPT_LOG_DIR}/`)) return undefined;
  return { path, removed: moved !== undefined || rows.some((row) => row === AFTER_A_REMOVAL) };
}

export function recordedLinesTouchedByPatch(patch: string): RecordedLineTouched[] {
  return `\n${patch}`
    .split(START_OF_A_FILE_IN_A_PATCH)
    .slice(1)
    .flatMap((part) => recordedLineTouchedInPart(part) ?? []);
}

function touchedRecordedLineFinding({ path, removed }: RecordedLineTouched): Finding {
  const what = removed ? "removes or moves" : "edits";
  return {
    rule: RULE,
    where: path,
    problem: `The change ${what} a recorded line of the kept log. A kept log is what an older boros wrote, and the log of an installation holds it for ever: it is never edited.`,
    fix: FIX_OF_A_TOUCHED_LINE,
  };
}

export function keptLogFindings(
  kinds: KindsOfTheLog,
  paths: readonly string[],
  patch: string | undefined,
): Finding[] {
  // unobservable: types: with no patch the reader of a patch finds no file either, so both ways answer the same
  const touched = patch === undefined ? [] : recordedLinesTouchedByPatch(patch);
  return [...touched.map(touchedRecordedLineFinding), ...kindsWithoutRecordedLineFindings(kinds, paths)];
}
