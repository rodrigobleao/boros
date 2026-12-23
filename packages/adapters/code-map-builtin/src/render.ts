import type { FileFacts, Module } from "./modules.ts";

/** What stands between two lines of the map. */
const JOINT = "\n";

const LEGEND =
  "A module is a package or a top folder. Each tracked file is listed with its number of lines, and with the names it exports when it is TypeScript or JavaScript.";

/**
 * A module at each amount of detail: with everything, without the names that its files export, and
 * alone. And how many lines its files have, which says how much of the project it is.
 */
type Shapes = {
  readonly full: string;
  readonly plain: string;
  readonly bare: string;
  readonly lines: number;
};

/** How many modules are listed without their files, and how many are not listed at all. */
type LeftOut = { readonly files: number; readonly modules: number };

/** A module and the text that the map has of it, which gets longer while there is room. */
type Chosen = { readonly shape: Shapes; text: string };

function linesOf(files: readonly FileFacts[]): number {
  return files.reduce((sum, file) => sum + (file.lines ?? 0), 0);
}

function fileLine(file: FileFacts, withNames: boolean): string {
  const size = file.lines === undefined ? "" : ` ${file.lines}`;
  const names = withNames && file.names.length > 0 ? `: ${file.names.join(", ")}` : "";
  return `  ${file.path}${size}${names}`;
}

function shapesOf(module: Module): Shapes {
  const lines = linesOf(module.files);
  const bare = `${module.name} (files: ${module.files.length}, lines: ${lines})`;
  const listed = (withNames: boolean) => module.files.map((file) => fileLine(file, withNames));
  return {
    full: [bare, ...listed(true)].join(JOINT),
    plain: [bare, ...listed(false)].join(JOINT),
    bare,
    lines,
  };
}

function legendOf(modules: readonly Module[]): string {
  const files = modules.flatMap((module) => module.files);
  return `Map of the project. Modules: ${modules.length}. Files: ${files.length}. Lines: ${linesOf(files)}. ${LEGEND}`;
}

function noticeOf(maxChars: number, left: LeftOut): string {
  return `${briefOf(maxChars)} The names that files export are not given. Modules listed without their files: ${left.files}. Modules not listed: ${left.modules}.`;
}

/** The notice without what was left out: for a size that holds the sentence that the map was cut, and no more. */
function briefOf(maxChars: number): string {
  return `Cut to fit in ${maxChars} characters.`;
}

/**
 * The shortest way to say that the map was cut, for a size too small for anything else: at most five
 * characters, since the suite of the port asks for the word at that size.
 */
const CUT_SHORTEST = "Cut.";

/** The room that a text takes in the map after the first line: its own length, and the joint before it. */
function costOf(text: string): number {
  return JOINT.length + text.length;
}

/**
 * The modules without the names that their files export, in as much detail as fits in the room: one
 * text for each, in their order. Every module is there before any lists its files. Then the room
 * that is left goes to the lists of files, the modules with the most lines first, since most of the
 * work is where most of the code is: each one lists its files if they still fit. When not even the
 * modules alone fit, the first ones are listed, as many as fit.
 */
function fitted(shapes: readonly Shapes[], room: number): string[] {
  const chosen: Chosen[] = [];
  let left = room;
  for (const shape of shapes) {
    left -= costOf(shape.bare);
    if (left < 0) return chosen.map((one) => one.text);
    chosen.push({ shape, text: shape.bare });
  }
  // The sort keeps equals in the order they came in, which is the order of the names.
  for (const one of chosen.toSorted((first, second) => second.shape.lines - first.shape.lines)) {
    const extra = one.shape.plain.length - one.shape.bare.length;
    if (extra > left) continue;
    one.text = one.shape.plain;
    left -= extra;
  }
  return chosen.map((one) => one.text);
}

/**
 * The map as text of at most `maxChars` characters: a first line that says what it is, and then
 * each module with its files. When the whole map does not fit, detail is left out in a fixed order,
 * and the second line says that the map was cut and what is missing: first the names that files
 * export, all of them, then the files of the modules that have no room, and the modules stay. A
 * module that is listed with nothing under it is one whose files were left out. A size too small
 * for the first two lines gets only a sentence that says the map was cut, the longest that fits,
 * and one too small even for the shortest gets the empty text, which is no map: never a text cut in
 * the middle, that could pass for a whole map.
 */
export function mapText(modules: readonly Module[], maxChars: number): string {
  const shapes = modules.map(shapesOf);
  const legend = legendOf(modules);
  const whole = [legend, ...shapes.map((shape) => shape.full)].join(JOINT);
  if (whole.length <= maxChars) return whole;
  // Saying what was left out takes room too: as much as the longest that it could be.
  const worst = noticeOf(maxChars, { files: shapes.length, modules: shapes.length });
  const parts = fitted(shapes, maxChars - legend.length - costOf(worst));
  const left = {
    files: shapes.filter((shape, at) => parts[at] === shape.bare).length,
    modules: shapes.length - parts.length,
  };
  const headed = [legend, noticeOf(maxChars, left), ...parts].join(JOINT);
  if (headed.length <= maxChars) return headed;
  const sayings = [noticeOf(maxChars, left), briefOf(maxChars), CUT_SHORTEST];
  return sayings.find((saying) => saying.length <= maxChars) ?? "";
}
