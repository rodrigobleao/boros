import type { Troubles } from "@boros/application";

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
    const now = new Set(wrong);
    for (const words of now) if (!before?.has(words)) this.say(words);
    this.lasting.set(about, now);
  }
}
