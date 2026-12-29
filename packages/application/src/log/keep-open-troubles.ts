import type { Instant } from "@boros/kernel";
import type { Application } from "../ports.ts";
import { isTroubleStillShown, type OpenTrouble } from "./open-troubles.ts";
import { cutTroubleToOneLine, type SubjectOfTrouble, saidBy } from "./troubles.ts";
import { listTroublesThatFit } from "./troubles-that-fit.ts";

type SayWords = (words: string) => void;

export type KeepingOfTroubles = { readonly endAfterLastWrite: () => Promise<void> };

function listOpenAfterTelling(
  { kind, about }: SubjectOfTrouble,
  before: readonly OpenTrouble[],
  told: readonly string[],
  since: Instant,
): OpenTrouble[] {
  if (told.length === 0) return [];
  const lines = new Set(told.map(cutTroubleToOneLine));
  const isMomentary = kind === "momentary";
  const staying = before.filter(({ words }) => lines.has(words) !== isMomentary);
  const wordsStaying = new Set(staying.map(({ words }) => words));
  const opened = [...lines].filter((words) => !wordsStaying.has(words));
  return [...staying, ...opened.map((words) => ({ kind, about, words, since }))];
}

function listOpenedAndClosed(
  before: readonly OpenTrouble[],
  after: readonly OpenTrouble[],
): readonly OpenTrouble[] {
  const closed = before.filter((trouble) => !after.includes(trouble));
  return [...closed, ...after.filter((trouble) => !before.includes(trouble))];
}

class WriterOfOpenTroubles {
  private readonly app: Pick<Application, "store" | "clock">;
  private readonly sayWriteFailed: SayWords;
  private open: readonly OpenTrouble[] = [];
  private toWrite: readonly OpenTrouble[] = [];
  private written: readonly OpenTrouble[] = [];
  private isStoreBehind = false;
  lastWrite: Promise<void> = Promise.resolve();

  constructor(app: Pick<Application, "store" | "clock">, sayWriteFailed: SayWords) {
    this.app = app;
    this.sayWriteFailed = sayWriteFailed;
  }

  writeWhatChanged(subject: SubjectOfTrouble, told: readonly string[]): void {
    const now = this.app.clock.now();
    // why: what ended and is told again after its day is new, and would stay left out by its first instant; held by "shows a trouble of something that ended for a day, and again when it is told after that"
    const stillOpen = this.open.filter((trouble) => isTroubleStillShown(trouble, now));
    const ofOthers = stillOpen.filter(({ about }) => about !== subject.about);
    const before = stillOpen.filter(({ about }) => about === subject.about);
    const open = [...ofOthers, ...listOpenAfterTelling(subject, before, told, now)];
    const fitting = listTroublesThatFit(open);
    // why: requests that fail without end, each in words of its own, would fill the memory of boros; held by "drops for good a momentary trouble that finds no room"
    this.open = open.filter((trouble) => trouble.kind !== "momentary" || fitting.includes(trouble));
    if (listOpenedAndClosed(this.toWrite, fitting).length === 0 && !this.isStoreBehind) return;
    this.toWrite = fitting;
    this.lastWrite = this.lastWrite.then(() => this.bringStoreTo(fitting));
  }

  private async bringStoreTo(fitting: readonly OpenTrouble[]): Promise<void> {
    const changed = listOpenedAndClosed(this.written, fitting);
    const subjects = new Map(changed.map(({ kind, about }) => [about, { kind, about }]));
    try {
      await this.app.store.transaction(async (tx) => {
        for (const subject of subjects.values())
          await tx.replaceOpenTroubles(
            subject,
            fitting.filter(({ about }) => about === subject.about),
          );
      });
      this.written = fitting;
      this.isStoreBehind = false;
    } catch (failure) {
      if (!this.isStoreBehind) this.sayWriteFailed(describeFailedWrite(failure));
      this.isStoreBehind = true;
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
