import { EffectSchema, StreamCommandSchema, StreamEventSchema } from "@boros/kernel";
import type { z } from "zod";
import { KEPT_LOG_DIR, READER_OF_STORED_ROWS_PATH } from "../constants.ts";
import type { Finding } from "../finding.ts";

type KindOfTheLog = Readonly<{ name: string; optionalKeys: readonly string[] }>;

export type KindsOfTheLog = Readonly<{
  events: readonly KindOfTheLog[];
  commands: readonly KindOfTheLog[];
  effects: readonly KindOfTheLog[];
}>;

export type FolderOfRecordedLines = keyof KindsOfTheLog;

export type RecordedLine =
  | Readonly<{ status: "read"; path: string; keys: readonly string[] }>
  | Readonly<{ status: "unread"; path: string; why: string }>;

type RecordedLineTouched = Readonly<{ path: string; removed: boolean }>;

const RULE = "boros/kept-log";
const START_OF_A_FILE_IN_A_PATCH = "\ndiff --git ";
const PATH_BEFORE_THE_CHANGE = "--- a/";
const MOVED_FROM = "rename from ";
const AFTER_A_REMOVAL = "+++ /dev/null";
const RECORDED_LINE_ENDING = ".json";

const FIX_OF_A_TOUCHED_LINE = `Put the file back as it was. If the reader no longer takes it, mend the reader in ${READER_OF_STORED_ROWS_PATH}, never the line, and record a new shape in a new file beside it.`;

const FIX_OF_AN_UNREAD_LINE =
  "If this change adds the file, write it as one document of JSON, in the shape of the other files of its folder. If the file was there before, put it back as it was.";

const WHAT_A_RECORDED_LINE_HOLDS = {
  events: 'one event as the store keeps it, { "meta": ..., "body": ... }',
  commands: "one command as StreamCommandSchema reads it",
  effects: "one effect as the store keeps it",
} as const;

const NAME_OF_EACH_KIND = { events: "event", commands: "command", effects: "effect" } as const;

const FOLDERS_OF_RECORDED_LINES = ["events", "commands", "effects"] as const;

function listKeysThatMayBeAbsent(shape: Readonly<Record<string, z.ZodType>>): string[] {
  return Object.entries(shape).flatMap(([key, schema]) => (schema.isOptional() ? [key] : []));
}

export function kindsOfTheLog(): KindsOfTheLog {
  return {
    events: StreamEventSchema.options.map(({ shape }) => ({
      name: shape.type.value,
      optionalKeys: listKeysThatMayBeAbsent(shape),
    })),
    commands: StreamCommandSchema.options.map(({ shape }) => ({
      name: shape.type.value,
      optionalKeys: listKeysThatMayBeAbsent(shape),
    })),
    effects: EffectSchema.options.map(({ shape }) => ({
      name: shape.kind.value,
      optionalKeys: listKeysThatMayBeAbsent(shape),
    })),
  };
}

export function folderOfRecordedLine(path: string): FolderOfRecordedLines | undefined {
  if (!path.endsWith(RECORDED_LINE_ENDING)) return undefined;
  return FOLDERS_OF_RECORDED_LINES.find((folder) => path.startsWith(`${KEPT_LOG_DIR}/${folder}/`));
}

function recordedLinesOfKind(
  lines: readonly RecordedLine[],
  folder: FolderOfRecordedLines,
  kind: string,
): RecordedLine[] {
  const start = `${KEPT_LOG_DIR}/${folder}/${kind}.`;
  return lines.filter(({ path }) => path.startsWith(start) && path.endsWith(RECORDED_LINE_ENDING));
}

function kindsWithoutRecordedLineFindings(kinds: KindsOfTheLog, lines: readonly RecordedLine[]): Finding[] {
  return FOLDERS_OF_RECORDED_LINES.flatMap((folder) =>
    kinds[folder]
      .filter(({ name }) => recordedLinesOfKind(lines, folder, name).length === 0)
      .map(({ name }) => ({
        rule: RULE,
        where: `${KEPT_LOG_DIR}/${folder}`,
        problem: `The ${NAME_OF_EACH_KIND[folder]} ${name} has no recorded line. Without one, nothing holds a later change of its schema to what boros writes today.`,
        fix: `Add ${KEPT_LOG_DIR}/${folder}/${name}.<what it shows>.json: ${WHAT_A_RECORDED_LINE_HOLDS[folder]}, with plain values made up for it.`,
      })),
  );
}

function optionalKeysHeldByNoLine(
  { name, optionalKeys }: KindOfTheLog,
  folder: FolderOfRecordedLines,
  lines: readonly RecordedLine[],
): string[] {
  const linesOfKind = recordedLinesOfKind(lines, folder, name);
  return optionalKeys.filter(
    (key) => !linesOfKind.some((line) => line.status === "read" && line.keys.includes(key)),
  );
}

function optionalKeysWithoutRecordedLineFindings(
  kinds: KindsOfTheLog,
  lines: readonly RecordedLine[],
): Finding[] {
  return FOLDERS_OF_RECORDED_LINES.flatMap((folder) =>
    kinds[folder].flatMap((kind) =>
      optionalKeysHeldByNoLine(kind, folder, lines).map((key) => ({
        rule: RULE,
        where: `${KEPT_LOG_DIR}/${folder}`,
        problem: `No recorded line of the ${NAME_OF_EACH_KIND[folder]} ${kind.name} holds its optional field ${key}. Without one, a later change that renames or tightens the field stops reading what boros writes today, and no test fails.`,
        fix: `Add ${KEPT_LOG_DIR}/${folder}/${kind.name}.<what it shows>.json holding ${key}: ${WHAT_A_RECORDED_LINE_HOLDS[folder]}, with plain values made up for it. Never drop the field from the schema to quiet this check.`,
      })),
    ),
  );
}

function unreadRecordedLineFindings(lines: readonly RecordedLine[]): Finding[] {
  return lines.flatMap((line) =>
    line.status === "unread"
      ? [
          {
            rule: RULE,
            where: line.path,
            problem: `The check cannot read this recorded line: ${line.why}`,
            fix: FIX_OF_AN_UNREAD_LINE,
          },
        ]
      : [],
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
  lines: readonly RecordedLine[],
  patch: string | undefined,
): Finding[] {
  // unobservable: types: with no patch the reader of a patch finds no file either, so both ways answer the same
  const touched = patch === undefined ? [] : recordedLinesTouchedByPatch(patch);
  return [
    ...touched.map(touchedRecordedLineFinding),
    ...unreadRecordedLineFindings(lines),
    ...kindsWithoutRecordedLineFindings(kinds, lines),
    ...optionalKeysWithoutRecordedLineFindings(kinds, lines),
  ];
}
