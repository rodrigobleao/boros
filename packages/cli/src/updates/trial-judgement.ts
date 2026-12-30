import { type Clock, countWithNoun, saidBy } from "@boros/application";
import { MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import { EXIT_OK } from "../constants.ts";
import { visibleLinesPrinted } from "../history/history.ts";
import { shortCommitShown } from "../history/history-words.ts";
import { commitOf } from "./commit.ts";
import type { LookAtVersion } from "./looks-at-version.ts";
import type { EndOfGoingBack } from "./put-back.ts";
import { describeRefusedMove } from "./refused-update.ts";
import type { EndOfServe, ServedVersion } from "./served-version.ts";
import { keepUnprovenVersion } from "./unproven-version.ts";
import {
  changeOpenTrialOf,
  closeOpenTrialOf,
  readTrialOfUpdate,
  type TrialOfUpdate,
} from "./update-trial.ts";

const LOOK_AT_VERSION_EVERY_MS = 10 * MS_PER_SECOND;

export type JudgeOfVersion = {
  readonly dataDir: string;
  readonly folder: string;
  readonly clock: Clock;
  readonly toldToEnd: AbortSignal;
  readonly looksFromCheapest: readonly LookAtVersion[];
  readonly wait: (ms: number, stop: AbortSignal) => Promise<void>;
  readonly startServe: () => ServedVersion;
  readonly goBack: (trial: TrialOfUpdate, why: string) => Promise<EndOfGoingBack>;
  readonly say: (line: string) => void;
};

type Judgement =
  | { readonly kind: "proved" }
  | { readonly kind: "unproven"; readonly why: string }
  | { readonly kind: "ended"; readonly end: EndOfServe }
  | { readonly kind: "toldToEnd" };

function describeEndOfTrial({ left, taken }: TrialOfUpdate, end: EndOfGoingBack, why: string): string {
  const wrong = `What was wrong with it:\n${visibleLinesPrinted(why).join("\n")}`;
  if (end.kind === "nothingMoved") {
    const kept = `commit ${shortCommitShown(taken)} was taken and did not prove itself, and it stays the version that runs, since the previous one could not be put back`;
    return `boros: ${kept}: ${end.why}\n${wrong}`;
  }
  const refused = describeRefusedMove({ tried: taken, running: left, stage: "trial" });
  return `boros: ${refused}${end.kind === "wentBack" ? "" : `; ${end.why}`}\n${wrong}`;
}

function describeEndsBeforeProof({ timesStarted }: TrialOfUpdate, { how, lastPrinted }: EndOfServe): string {
  const starts = `It was started ${countWithNoun(timesStarted, "time")} and did not prove itself`;
  const printed = lastPrinted === "" ? "It printed nothing." : `The last it printed:\n${lastPrinted}`;
  return `${starts}: the last time ${how}. ${printed}`;
}

async function finishGoingBack(
  { dataDir, folder, clock, goBack, say }: JudgeOfVersion,
  trial: TrialOfUpdate,
  why: string,
): Promise<EndOfGoingBack["kind"]> {
  const isBackAlready = commitOf(folder) === trial.left;
  const end = isBackAlready ? ({ kind: "wentBack" } as const) : await goBack(trial, why);
  if (end.kind === "nothingMoved") {
    // why: a judge that dies between the two writes leaves the verdict or the mark, never neither; held by "leaves the verdict in the trial when the mark cannot be written"
    keepUnprovenVersion(dataDir, { commit: trial.taken, why, whyNotPutBack: end.why, since: clock.now() });
  }
  closeOpenTrialOf(trial.taken, dataDir);
  say(describeEndOfTrial(trial, end, why));
  return end.kind;
}

function closeTrialOfVersionReplaced({ dataDir, folder }: JudgeOfVersion, { taken }: TrialOfUpdate): void {
  const found = commitOf(folder);
  // why: a folder whose commit cannot be read may still hold the version on trial; held by "judges on when the commit of the runtime folder cannot be read"
  if (found !== undefined && found !== taken) closeOpenTrialOf(taken, dataDir);
}

async function settleTrialBeforeStart(judge: JudgeOfVersion): Promise<TrialOfUpdate | undefined> {
  const read = readTrialOfUpdate(judge.dataDir);
  if (read.kind === "none") return undefined;
  if (read.kind === "unreadable") throw new Error("the file of its trial does not read as one");
  const { trial } = read;
  if (trial.givenUp !== undefined) {
    await finishGoingBack(judge, trial, trial.givenUp.why);
    return undefined;
  }
  closeTrialOfVersionReplaced(judge, trial);
  return trial;
}

async function findWhatDoesNotHold(
  looks: readonly LookAtVersion[],
  isLastLook: boolean,
  served: ServedVersion,
  stop: AbortSignal,
): Promise<readonly string[]> {
  const found: string[] = [];
  for (const look of looks) {
    const wrong = await look(served, stop);
    if (wrong !== undefined) found.push(wrong);
    if (found.length > 0 && !isLastLook) break;
  }
  return found;
}

async function lookUntilProofOrLimit(
  { clock, looksFromCheapest, wait }: JudgeOfVersion,
  { limits }: TrialOfUpdate,
  served: ServedVersion,
  stop: AbortSignal,
): Promise<Judgement> {
  const { proveWithinMinutes } = limits;
  const limit = clock.now() + proveWithinMinutes * MS_PER_MINUTE;
  for (;;) {
    // why: a machine that slept past the limit gave the version no time, so the clock is read before a look and never after it; held by "looks once more after a sleep past the limit, and finds that the version works"
    const isLastLook = clock.now() >= limit;
    const wrong = await findWhatDoesNotHold(looksFromCheapest, isLastLook, served, stop);
    if (wrong.length === 0) return { kind: "proved" };
    const time = countWithNoun(proveWithinMinutes, "minute");
    if (isLastLook)
      return { kind: "unproven", why: [`It did not prove itself in ${time}.`, ...wrong].join("\n") };
    await wait(LOOK_AT_VERSION_EVERY_MS, stop);
  }
}

async function followUntilJudgement(
  judge: JudgeOfVersion,
  trial: TrialOfUpdate,
  served: ServedVersion,
): Promise<Judgement> {
  const looking = new AbortController();
  const toldToEnd = new Promise<Judgement>((resolve) => {
    judge.toldToEnd.addEventListener("abort", () => resolve({ kind: "toldToEnd" }));
  });
  const ended = served.ended.then((end): Judgement => ({ kind: "ended", end }));
  try {
    return await Promise.race([
      toldToEnd,
      ended,
      lookUntilProofOrLimit(judge, trial, served, looking.signal),
    ]);
  } finally {
    looking.abort();
  }
}

function keepEndOfStart({ dataDir }: JudgeOfVersion, trial: TrialOfUpdate, end: EndOfServe): void {
  const { how, lastPrinted } = end;
  changeOpenTrialOf(trial.taken, dataDir, (open) => ({ ...open, endOfLastStart: { how, lastPrinted } }));
}

async function giveVersionUp(
  judge: JudgeOfVersion,
  trial: TrialOfUpdate,
  served: ServedVersion,
  why: string,
): Promise<void> {
  const givenUp = changeOpenTrialOf(trial.taken, judge.dataDir, (open) => ({ ...open, givenUp: { why } }));
  if (givenUp === undefined) return;
  if ((await finishGoingBack(judge, givenUp, why)) !== "nothingMoved") served.endInTime();
}

async function judgeServedVersion(
  judge: JudgeOfVersion,
  trial: TrialOfUpdate,
  served: ServedVersion,
): Promise<void> {
  const { taken, timesStarted, limits } = trial;
  const judgement = await followUntilJudgement(judge, trial, served);
  closeTrialOfVersionReplaced(judge, trial);
  switch (judgement.kind) {
    case "proved":
      return closeOpenTrialOf(taken, judge.dataDir);
    case "unproven":
      return giveVersionUp(judge, trial, served, judgement.why);
    case "toldToEnd":
      changeOpenTrialOf(taken, judge.dataDir, (open) => ({ ...open, timesStarted: open.timesStarted - 1 }));
      return keepEndOfStart(judge, trial, await served.ended);
    case "ended":
      keepEndOfStart(judge, trial, judgement.end);
      if (timesStarted <= limits.maxEndsBeforeProof) return;
      return giveVersionUp(judge, trial, served, describeEndsBeforeProof(trial, judgement.end));
  }
}

async function judgeOrSayWhyNot<Judged>(
  { say }: JudgeOfVersion,
  judging: () => Promise<Judged>,
): Promise<Judged | undefined> {
  try {
    return await judging();
  } catch (failure) {
    say(`boros: the version that starts is not judged: ${saidBy(failure)}`);
    return undefined;
  }
}

export async function serveUnderJudgement(judge: JudgeOfVersion): Promise<number> {
  const settled = await judgeOrSayWhyNot(judge, () => settleTrialBeforeStart(judge));
  if (judge.toldToEnd.aborted) return EXIT_OK;
  const countStart = async () =>
    settled &&
    changeOpenTrialOf(settled.taken, judge.dataDir, (open) => ({
      ...open,
      timesStarted: open.timesStarted + 1,
    }));
  const trial = await judgeOrSayWhyNot(judge, countStart);
  const served = judge.startServe();
  judge.toldToEnd.addEventListener("abort", served.tellToEnd);
  if (trial !== undefined) await judgeOrSayWhyNot(judge, () => judgeServedVersion(judge, trial, served));
  const { exitCode } = await served.ended;
  return exitCode;
}
