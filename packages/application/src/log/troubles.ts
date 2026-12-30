// why: a program may answer with pages, and a trouble is one line that a person reads at a glance; held by "is cut when it is longer than a person reads at a glance, with a mark where it was cut"
export const MAX_TROUBLE_CHARS = 1_000;

const MARK_OF_CUT_TROUBLE = " [cut]";

export const KINDS_OF_TROUBLE = ["lasting", "ended", "momentary"] as const;

export type SubjectOfTrouble = {
  readonly kind: (typeof KINDS_OF_TROUBLE)[number];
  readonly about: string;
};

export function subjectThatMayWorkAgain(about: string): SubjectOfTrouble {
  return { kind: "lasting", about };
}

export function subjectThatEnded(about: string): SubjectOfTrouble {
  return { kind: "ended", about };
}

export function subjectOfMomentaryTroubles(about: string): SubjectOfTrouble {
  return { kind: "momentary", about };
}

export function cutTroubleToOneLine(words: string): string {
  const line = words.replaceAll(/\s+/g, " ").trim();
  if (line.length <= MAX_TROUBLE_CHARS) return line;
  return `${line.slice(0, MAX_TROUBLE_CHARS - MARK_OF_CUT_TROUBLE.length)}${MARK_OF_CUT_TROUBLE}`;
}

/**
 * Where boros says that something went wrong and stopped no work: a notice that nobody received,
 * a map that could not be made, a place where work is asked that could not be read. The work went
 * on, so no stream waits for it and no event tells of it, and without this port it would be known
 * nowhere. It is read by whoever runs boros. It takes this one kind of message: what went well,
 * and what boros is doing, are not said here.
 */
export interface Troubles {
  /**
   * Takes everything that is wrong right now with one thing, each trouble in words that stand by
   * themselves, and nothing when all is well with it again. The words never start with the name of
   * the program: whoever stands behind the port puts it there. `about` names the thing, the same way
   * every time: the map of a project, the work of this boros. It is told again at every pass,
   * whether or not anything changed, and whoever stands behind the port says each trouble once
   * for as long as it lasts, and again when it was over and came back. Telling never fails.
   */
  tell(subject: SubjectOfTrouble, wrong: readonly string[]): void;
}

export type HearTelling = Troubles["tell"];

export interface TroublesOfBoros extends Troubles {
  hearEachTelling(hear: HearTelling): () => void;
}

export class HearersOfTroubles {
  private readonly hearers = new Set<HearTelling>();

  addHearer(hear: HearTelling): () => void {
    this.hearers.add(hear);
    return () => this.hearers.delete(hear);
  }

  passOnTelling(subject: SubjectOfTrouble, wrong: readonly string[]): void {
    for (const hear of this.hearers) hear(subject, wrong);
  }
}

/** What a failure said, whatever was thrown. */
export function saidBy(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

export async function describeFailureToRecord(recording: Promise<void>): Promise<string[]> {
  try {
    await recording;
    return [];
  } catch (failure) {
    return [`What came of it could not be recorded. ${saidBy(failure)}`];
  }
}
