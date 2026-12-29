import {
  MAX_TROUBLE_CHARS,
  oneLine,
  type PrintedByUpdate,
  type RefusedUpdate,
  replaceLinesThatHoldKeys,
  subjectThatMayWorkAgain,
  type Troubles,
} from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { visibleLinesPrinted } from "../history/history.ts";
import { shortCommitShown } from "../history/history-words.ts";

export type StageOfCommitGivenUp = Extract<RefusedUpdate["stage"], "putBack" | "trial">;

const SUBJECT_OF_REFUSED_COMMITS = subjectThatMayWorkAgain("the commits that this boros refused to move to");

const REFUSAL_OF_EACH_STAGE = {
  take: "could not be taken into a copy of the code",
  install: "could not be installed",
  doctor: "was refused by its doctor",
  rehearsal: "was refused by its rehearsal of the gates",
} as const satisfies Readonly<Record<Exclude<RefusedUpdate["stage"], StageOfCommitGivenUp>, string>>;

type RefusedMove = Pick<RefusedUpdate, "tried" | "running" | "stage">;

type PartKept = PrintedByUpdate["kept"];

export function describeRefusedMove({ tried, running, stage }: RefusedMove): string {
  const commit = `commit ${shortCommitShown(tried)}`;
  if (stage === "putBack")
    return `${commit} was given up with boros put-back, to run ${shortCommitShown(running)} again`;
  if (stage === "trial")
    return `${commit} was taken and did not prove itself, and ${shortCommitShown(running)} runs again`;
  return `${commit} ${REFUSAL_OF_EACH_STAGE[stage]}, and ${shortCommitShown(running)} went on running`;
}

function findPartKeptAtStage(stage: RefusedUpdate["stage"]): PartKept {
  return stage === "rehearsal" || stage === "trial" ? "start" : "end";
}

function quoteLastWordsThatFitTrouble(refusal: string, said: string): string {
  const opening = `${refusal} The last it said: `;
  // why: a trouble is cut at its end, and the last that a program printed says why it failed; held by "says the end of a long output of an install, where the cause is"
  return `${opening}${said.slice(-(MAX_TROUBLE_CHARS - opening.length))}`;
}

function describeTroubleOfRefusedMove(move: RefusedMove, { printed, kept }: PrintedByUpdate): string {
  const refusal = `This boros was not updated: ${describeRefusedMove(move)}.`;
  const said = oneLine(visibleLinesPrinted(printed).join(" "));
  if (said === "") return `${refusal} It said nothing.`;
  switch (kept) {
    case "start":
      return `${refusal} It said: ${said}`;
    case "end":
      return quoteLastWordsThatFitTrouble(refusal, said);
  }
}

export class TellingOfRefusedCommits {
  private readonly troubles: Troubles;
  private readonly wordsOfEachRefusal = new Map<CommitId, string>();

  constructor(troubles: Troubles) {
    this.troubles = troubles;
  }

  tellRefusalJustRecorded(refused: RefusedUpdate, { printed, kept }: PrintedByUpdate): void {
    // why: the record keeps whole lines, and drops a last line longer than it holds, where the cause may be; held by "says the end of a long output of an install, where the cause is"
    const told = { printed: replaceLinesThatHoldKeys(printed), kept };
    const words = describeTroubleOfRefusedMove(refused, told);
    this.wordsOfEachRefusal.set(refused.tried, words);
    this.troubles.tell(SUBJECT_OF_REFUSED_COMMITS, [words]);
  }

  tellRefusalRecordedBefore(refused: RefusedUpdate): void {
    const { stage, tried, said } = refused;
    const recorded = { printed: said, kept: findPartKeptAtStage(stage) };
    const words = this.wordsOfEachRefusal.get(tried) ?? describeTroubleOfRefusedMove(refused, recorded);
    this.troubles.tell(SUBJECT_OF_REFUSED_COMMITS, stage === "putBack" ? [] : [words]);
  }

  tellNoCommitRefused(): void {
    this.troubles.tell(SUBJECT_OF_REFUSED_COMMITS, []);
  }
}
