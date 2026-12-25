import {
  type Awaitable,
  countWithNoun,
  type Keeper,
  oneLine,
  recordTelling,
  saidBy,
  type Troubles,
  type WorkStore,
} from "@boros/application";
import { type Instant, instantBeforeWhichTroublesAreForgotten, type KeptTrouble } from "@boros/kernel";
import { instantShown } from "./format.ts";
import { withoutTerminalSequences } from "./history.ts";

/**
 * The longest trouble that is said. What a program answered can run to pages, and a trouble is one
 * line that a person reads at a glance: twice the summary of a run leaves the cause in it.
 */
const MAX_TROUBLE_CHARS = 1_000;

/** What ends a trouble that was cut, so that whoever reads it knows there was more. */
const CUT_MARK = " [cut]";

const NULL_CHARACTER = "\0";

/** A trouble as it is said: on one line, whatever the program it quotes wrote over several, and short. */
function lineOf(words: string): string {
  // why: a file keeps no null character and no half of an emoji, and a trouble told again must be found in the words that were kept; held by "are kept as they are said, and found again when told again, when they %s"
  const line = oneLine(withoutTerminalSequences(oneLine(words.replaceAll(NULL_CHARACTER, " "))));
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
 */
export class TroublesSaidOnce implements Troubles {
  private readonly say: (words: string) => void;
  private keeper: Keeper | undefined;
  /** What was wrong with each thing when it was last told. It was said, and is not said again while it lasts. */
  private readonly lasting = new Map<string, ReadonlySet<string>>();
  private readonly lastToldAt = new Map<string, Instant>();
  private recordings: Promise<void> = Promise.resolve();
  private lastFailureSaid: string | undefined;

  constructor(say: (words: string) => void = onErrorOutput, keeper?: Keeper) {
    this.say = say;
    this.keeper = keeper;
  }

  tell(about: string, wrong: readonly string[]): void {
    const lines = [...new Set(wrong.map(lineOf))];
    const { keeper } = this;
    if (keeper !== undefined) this.endTroublesToldNoMore(about, keeper);
    this.sayOnce(about, lines);
    if (keeper === undefined) return;
    this.recordings = this.recordings
      .then(() => recordTelling(keeper, about, lines))
      .then(
        () => {
          this.lastFailureSaid = undefined;
        },
        (failure: unknown) => this.sayThatTellingWasNotRecorded(failure),
      );
  }

  private sayThatTellingWasNotRecorded(failure: unknown): void {
    const words = lineOf(`The troubles could not be kept, and are only said here: ${saidBy(failure)}`);
    if (words !== this.lastFailureSaid) this.say(words);
    this.lastFailureSaid = words;
  }

  everyTellingKept(): Promise<void> {
    return this.recordings;
  }

  async closeOnceEveryTellingIsRecorded(close: () => Awaitable<void>): Promise<void> {
    // why: a trouble may be told while the ones before it are recorded; held by "are all kept before the store closes, also those told while it waits to close"
    let seen: Promise<void>;
    do {
      seen = this.recordings;
      await seen;
    } while (seen !== this.recordings);
    this.keeper = undefined;
    await close();
  }

  private endTroublesToldNoMore(about: string, { clock, policy }: Keeper): void {
    const now = clock.now();
    const before = instantBeforeWhichTroublesAreForgotten(now, policy);
    for (const [thing, at] of this.lastToldAt) if (at < before) this.lasting.delete(thing);
    this.lastToldAt.set(about, now);
  }

  private sayOnce(about: string, lines: readonly string[]): void {
    const before = this.lasting.get(about);
    for (const words of lines) if (!before?.has(words)) this.say(words);
    this.lasting.set(about, new Set(lines));
  }
}

export function storeClosedAfterTroublesAreRecorded(store: WorkStore, troubles: TroublesSaidOnce): WorkStore {
  return {
    transaction: (work) => store.transaction(work),
    close: () => troubles.closeOnceEveryTellingIsRecorded(() => store.close()),
  };
}

export function describeOpenTroublesAsLines(open: readonly KeptTrouble[]): string[] {
  if (open.length === 0) return [];
  return [
    `${countWithNoun(open.length, "open trouble")}, the oldest first:`,
    ...open.map(
      ({ about, words, firstTold, lastTold }) =>
        `  ${withoutTerminalSequences(about)}: ${withoutTerminalSequences(words)} (first told ${instantShown(firstTold)}, last told ${instantShown(lastTold)})`,
    ),
  ];
}
