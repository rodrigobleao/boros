import {
  cutTroubleToOneLine,
  HearersOfTroubles,
  type HearTelling,
  type SubjectOfTrouble,
  type TroublesOfBoros,
} from "@boros/application";

export function sayOnErrorOutput(words: string): void {
  process.stderr.write(`boros: ${words}\n`);
}

/**
 * The troubles of boros, said on its error output, where whoever runs boros reads them. A trouble
 * is said once for as long as it lasts: a pass that finds the same thing wrong again says nothing.
 * It is said again when it was over and came back. A trouble of one thing never hides another, of
 * that thing or of any other.
 */
export class TroublesSaidOnce implements TroublesOfBoros {
  private readonly say: (words: string) => void;
  private readonly hearers = new HearersOfTroubles();
  /** What was wrong with each thing when it was last told. It was said, and is not said again while it lasts. */
  private readonly lasting = new Map<string, ReadonlySet<string>>();

  constructor(say: (words: string) => void = sayOnErrorOutput) {
    this.say = say;
  }

  hearEachTelling(hear: HearTelling): () => void {
    return this.hearers.addHearer(hear);
  }

  tell(subject: SubjectOfTrouble, wrong: readonly string[]): void {
    const { about, kind } = subject;
    const before = this.lasting.get(about);
    const now = new Set(wrong.map(cutTroubleToOneLine));
    for (const words of now) if (!before?.has(words)) this.say(words);
    if (kind !== "momentary") this.lasting.set(about, now);
    this.hearers.passOnTelling(subject, wrong);
  }
}
