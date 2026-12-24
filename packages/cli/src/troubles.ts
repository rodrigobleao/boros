import { type Keeper, recordTelling, saidBy, type Troubles, type WorkStore } from "@boros/application";
import { type Instant, type KeptTrouble, troublesForgottenBefore } from "@boros/kernel";
import { counted, instantShown } from "./format.ts";

/**
 * The longest trouble that is said. What a program answered can run to pages, and a trouble is one
 * line that a person reads at a glance: twice the summary of a run leaves the cause in it.
 */
const MAX_TROUBLE_CHARS = 1_000;

/** What ends a trouble that was cut, so that whoever reads it knows there was more. */
const CUT_MARK = " [cut]";

/** The character that ends a text where the store reads it back, whatever comes after it. */
const NO_CHARACTER = "\0";

/**
 * A trouble as it is said: on one line, whatever the program it quotes wrote over several, and short.
 * The store gives these words back as they are, so that a trouble told again is found among the ones
 * kept: a character that was cut in two, which no file holds, has the mark of a lost one in its place.
 */
function lineOf(words: string): string {
  const line = words.replaceAll(NO_CHARACTER, " ").replaceAll(/\s+/g, " ").trim();
  const short =
    line.length <= MAX_TROUBLE_CHARS
      ? line
      : `${line.slice(0, MAX_TROUBLE_CHARS - CUT_MARK.length)}${CUT_MARK}`;
  return short.toWellFormed();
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
 *
 * Given where to keep them, every telling is also recorded there, in the words it was said in, one
 * after another in the order they were told, so that the troubles that are open outlive the
 * process, and one that was told no more for the days of the policy is over here as it is there: told
 * after that, it is said again. A telling that could not be recorded is said, once while that lasts, and never thrown.
 */
export class TroublesSaidOnce implements Troubles {
  private readonly say: (words: string) => void;
  private readonly keeper: Keeper | undefined;
  /** What was wrong with each thing when it was last told. It was said, and is not said again while it lasts. */
  private readonly lasting = new Map<string, ReadonlySet<string>>();
  /** When each thing was last told, by the clock of where the troubles are kept. */
  private readonly toldAt = new Map<string, Instant>();
  /** The recordings told so far, one after another. It never fails: a failure is said instead. */
  private recordings: Promise<void> = Promise.resolve();
  /** Why the last recording failed, as it was said, while recordings fail: it is not said again. */
  private lost: string | undefined;

  constructor(say: (words: string) => void = onErrorOutput, keeper?: Keeper) {
    this.say = say;
    this.keeper = keeper;
  }

  tell(about: string, wrong: readonly string[]): void {
    const lines = [...new Set(wrong.map(lineOf))];
    const { keeper } = this;
    if (keeper !== undefined) this.endThoseToldNoMore(about, keeper);
    this.sayOnce(about, lines);
    if (keeper === undefined) return;
    this.recordings = this.recordings
      .then(() => recordTelling(keeper, about, lines))
      .then(
        () => {
          this.lost = undefined;
        },
        (failure: unknown) => this.sayLost(failure),
      );
  }

  /** Says that a telling could not be recorded, unless that was just said for the same reason. */
  private sayLost(failure: unknown): void {
    const words = lineOf(`The troubles could not be kept, and are only said here: ${saidBy(failure)}`);
    if (words !== this.lost) this.say(words);
    this.lost = words;
  }

  /** Answers when every telling so far was recorded, or its failure said. */
  recorded(): Promise<void> {
    return this.recordings;
  }

  /** Ends what lasted of every thing that was told no more for the days of the policy, as `about` is told now. */
  private endThoseToldNoMore(about: string, { clock, policy }: Keeper): void {
    const now = clock.now();
    const before = troublesForgottenBefore(now, policy);
    for (const [thing, at] of this.toldAt) if (at < before) this.lasting.delete(thing);
    this.toldAt.set(about, now);
  }

  private sayOnce(about: string, lines: readonly string[]): void {
    const before = this.lasting.get(about);
    for (const words of lines) if (!before?.has(words)) this.say(words);
    this.lasting.set(about, new Set(lines));
  }
}

/**
 * The store, closed only once every telling of `troubles` that was under way is recorded, so that
 * a command that ends right after a trouble leaves it kept.
 */
export function closedAfterTroubles(store: WorkStore, troubles: TroublesSaidOnce): WorkStore {
  return {
    transaction: (work) => store.transaction(work),
    close: async () => {
      await troubles.recorded();
      await store.close();
    },
  };
}

/**
 * The troubles that are open, as the owner reads them where boros says how it stands: a title, then
 * one line each, in the order given, with what it is about, its words as they were told, and when
 * it was told first and last. Nothing at all when none is open.
 */
export function troubleLines(open: readonly KeptTrouble[]): string[] {
  if (open.length === 0) return [];
  return [
    `${counted(open.length, "open trouble")}, the oldest first:`,
    ...open.map(
      ({ about, words, firstTold, lastTold }) =>
        `  ${about}: ${words} (first told ${instantShown(firstTold)}, last told ${instantShown(lastTold)})`,
    ),
  ];
}
