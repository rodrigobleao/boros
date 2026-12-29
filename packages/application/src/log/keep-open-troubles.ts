import type { Application } from "../ports.ts";
import { isTroubleStillShown, type WordsOfTrouble } from "./open-troubles.ts";
import { cutTroubleToOneLine, type SubjectOfTrouble, saidBy } from "./troubles.ts";

type SayWords = (words: string) => void;

export type KeepingOfTroubles = { readonly endAfterLastWrite: () => Promise<void> };

class WriterOfOpenTroubles {
  private readonly app: Pick<Application, "store" | "clock">;
  private readonly sayWriteFailed: SayWords;
  private readonly wrongOfEachThing = new Map<string, readonly WordsOfTrouble[]>();
  private readonly thingsNotWritten = new Set<string>();
  private isFailureSaid = false;
  lastWrite: Promise<void> = Promise.resolve();

  constructor(app: Pick<Application, "store" | "clock">, sayWriteFailed: SayWords) {
    this.app = app;
    this.sayWriteFailed = sayWriteFailed;
  }

  writeWhatChanged(subject: SubjectOfTrouble, told: readonly string[]): void {
    const now = this.app.clock.now();
    const known = this.wrongOfEachThing.get(subject.about) ?? [];
    // why: what ended and is told again after its day is new, and would stay left out by its first instant; held by "shows a trouble of something that ended for a day, and again when it is told after that"
    const before = known.filter((each) => isTroubleStillShown({ ...subject, ...each }, now));
    const wrong = [...new Set(told.map(cutTroubleToOneLine))].map(
      (words) => before.find((each) => each.words === words) ?? { words, since: now },
    );
    const isUnchanged = wrong.length === before.length && wrong.every((each) => before.includes(each));
    if (isUnchanged && !this.thingsNotWritten.has(subject.about)) return;
    this.wrongOfEachThing.set(subject.about, wrong);
    this.lastWrite = this.lastWrite.then(() => this.replaceInStore(subject, wrong));
  }

  private async replaceInStore(subject: SubjectOfTrouble, wrong: readonly WordsOfTrouble[]): Promise<void> {
    try {
      await this.app.store.transaction((tx) => tx.replaceOpenTroubles(subject, wrong));
      this.thingsNotWritten.delete(subject.about);
      this.isFailureSaid = false;
    } catch (failure) {
      this.thingsNotWritten.add(subject.about);
      if (!this.isFailureSaid) this.sayWriteFailed(describeFailedWrite(failure));
      this.isFailureSaid = true;
    }
  }
}

function describeFailedWrite(failure: unknown): string {
  return `The store could not be told which troubles are open, so what it shows of them is behind. ${saidBy(failure)}`;
}

export async function keepOpenTroubles(
  app: Pick<Application, "store" | "clock" | "troubles">,
  sayWriteFailed: SayWords,
): Promise<KeepingOfTroubles> {
  await app.store.transaction((tx) => tx.dropOpenTroubles());
  const writer = new WriterOfOpenTroubles(app, sayWriteFailed);
  const stopHearing = app.troubles.hearEachTelling((subject, wrong) =>
    writer.writeWhatChanged(subject, wrong),
  );
  return {
    endAfterLastWrite: () => {
      stopHearing();
      return writer.lastWrite;
    },
  };
}
