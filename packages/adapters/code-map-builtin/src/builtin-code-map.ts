import { readFile, realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { CodeMap, CodeMapRequest, ProjectConfig, WorkspaceRef } from "@boros/application";
import { exportedNames } from "./exports.ts";
import { type FileFacts, modulesOf } from "./modules.ts";
import { mapText } from "./render.ts";

/**
 * A file longer than this is not read: it is data, or it was made by a program, and it is listed
 * without its number of lines. It also keeps the making of a map from holding a huge file in memory.
 */
const MAX_FILE_BYTES = 1_000_000;

/** A file that holds this character is not text, and has no lines to count. */
const NOT_TEXT = "\0";

const LINE_END = /\n/g;

/** A last line that no line end closes. It is a line all the same. */
const OPEN_LAST_LINE = /[^\n]$/;

/** The files whose exported names are read: TypeScript and JavaScript, in every ending they have. */
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/**
 * Characters that command a terminal, end a line or change the direction of the text. A name that
 * holds one could pass for a line of the map, or for words to whoever reads it.
 */
const NOT_WRITTEN = /[\p{Cc}\p{Cf}]/gu;

/** What stands in the map where a name had such a character. */
const UNWRITTEN = "?";

/**
 * Answers the files of a project that its map is made from, as paths from the top of the workspace
 * with `/` between folders. The entry point gives the one that asks git for what it tracks, so that
 * what a project ignores is not in its map.
 */
export type TrackedFiles = (project: ProjectConfig, workspace: WorkspaceRef) => Promise<readonly string[]>;

function linesIn(text: string): number {
  const ended = text.match(LINE_END)?.length ?? 0;
  return OPEN_LAST_LINE.test(text) ? ended + 1 : ended;
}

/**
 * What is read of one file. Nothing for a path that leads out of the workspace, for one that is not
 * a file, and for one that goes through a link: a link can lead anywhere on the machine, and what
 * is read here ends in what an agent is told. So a file is read only where its path says it is.
 */
async function factsOf(root: string, path: string): Promise<FileFacts | undefined> {
  const place = resolve(root, path);
  if (!place.startsWith(`${root}${sep}`)) return undefined;
  if ((await realpath(place).catch(() => undefined)) !== place) return undefined;
  const found = await stat(place);
  if (!found.isFile()) return undefined;
  const unread = { path: path.replaceAll(NOT_WRITTEN, UNWRITTEN), lines: undefined, names: [] };
  if (found.size > MAX_FILE_BYTES) return unread;
  const text = await readFile(place, "utf8");
  if (text.includes(NOT_TEXT)) return unread;
  return { ...unread, lines: linesIn(text), names: SCRIPT.test(path) ? exportedNames(text) : [] };
}

/**
 * The map that boros makes by itself, with no model and no network, and without running anything:
 * the modules of the project, the files of each with their number of lines, and the names that the
 * TypeScript and JavaScript files export. It reads the files of the workspace that it is told are
 * tracked, and changes nothing. The same files give the same text.
 */
export class BuiltinCodeMap implements CodeMap {
  private readonly tracked: TrackedFiles;

  constructor(tracked: TrackedFiles) {
    this.tracked = tracked;
  }

  async describe({ project, workspace, maxChars }: CodeMapRequest): Promise<string> {
    const root = await realpath(workspace.path);
    const files: FileFacts[] = [];
    for (const path of await this.tracked(project, workspace)) {
      const facts = await factsOf(root, path);
      if (facts) files.push(facts);
    }
    return mapText(modulesOf(files), maxChars);
  }
}
