import type { Troubles } from "@boros/application";

/**
 * The longest trouble that is said. What a program answered can run to pages, and a trouble is one
 * line that a person reads at a glance: twice the summary of a run leaves the cause in it.
 */
export const MAX_TROUBLE_CHARS = 1_000;

/** What ends a trouble that was cut, so that whoever reads it knows there was more. */
const CUT_MARK = " [cut]";

/** A trouble as it is said: on one line, whatever the program it quotes wrote over several, and short. */
function lineOf(words: string): string {
  const line = words.replaceAll(/\s+/g, " ").trim();
  if (line.length <= MAX_TROUBLE_CHARS) return line;
  return `${line.slice(0, MAX_TROUBLE_CHARS - CUT_MARK.length)}${CUT_MARK}`;
}

/** Where boros says what went wrong and stopped no work: its error output, one line each time. */
function onErrorOutput(words: string): void {
  process.stderr.write(`boros: ${words}\n`);
}

/**
 * The troubles of boros, said on its error output, where whoever runs boros reads them. A trouble
 * is said once for as long as it lasts: a pass that finds the same thing wrong again says nothing.
 * It is said again when it was over and came back. A trouble of one thing never hides another, of
 * that thing or of any other.
 */
export class TroublesSaidOnce implements Troubles {
  private readonly say: (words: string) => void;
  /** What was wrong with each thing when it was last told. It was said, and is not said again while it lasts. */
  private readonly lasting = new Map<string, ReadonlySet<string>>();

  constructor(say: (words: string) => void = onErrorOutput) {
    this.say = say;
  }

  tell(about: string, wrong: readonly string[]): void {
    const before = this.lasting.get(about);
    const now = new Set(wrong.map(lineOf));
    for (const words of now) if (!before?.has(words)) this.say(words);
    this.lasting.set(about, now);
  }
}
