import { MAX_TAKEN_VERDICTS_TRIED_BY_ONE_SHARD } from "../constants.ts";
import { pickWrongChanges, type WrongChangesByKeptVerdicts } from "../kept/taken-verdicts.ts";
import { isJudgedResult, isNoticedResult, type Outcome, type Round, type Target } from "../runs/outcome.ts";
import { type Found, verdictOf } from "../verdict/verdict.ts";
import { tryAll, type Ways } from "./round.ts";

export const WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS = "A kept verdict differs: ";

export type FoundBeforeRound = Omit<Found, keyof Round>;

export type KeptVerdictsOfChange = Pick<WrongChangesByKeptVerdicts, "taken" | "triedAnyway"> & {
  readonly offered: readonly Target[];
};

function joinRounds(rounds: readonly Round[]): Round {
  const outcomes = rounds.flatMap((round) => round.outcomes);
  const failing = rounds.flatMap((round) => round.failing);
  const unheld = outcomes.filter(({ result }) => result === "unheld");
  return {
    outcomes,
    failing: [...new Map(failing.map((test) => [test.file, test])).values()],
    unheld: [...new Set(unheld.map(({ mutant }) => mutant.file))],
    notRun: [...new Set(rounds.flatMap((round) => round.notRun))],
  };
}

function endWithoutTryingTaken(found: Found, taken: number, say: (line: string) => void): Found {
  const why = `After a kept verdict that differs, a shard takes none. This one cannot try what was taken: ${taken} wrong changes, and one shard tries at most ${MAX_TAKEN_VERDICTS_TRIED_BY_ONE_SHARD} beside its own.`;
  if (verdictOf(found).passes) throw new Error(`${why} Start the round again with no kept verdicts.`);
  say(why);
  return found;
}

export async function tryShareBesideKeptVerdicts(
  root: string,
  share: readonly Target[],
  { offered, taken, triedAnyway }: KeptVerdictsOfChange,
  foundBefore: FoundBeforeRound,
  ways: Ways,
): Promise<Found> {
  const { say } = ways;
  const round = await tryAll(root, share, ways);
  const isDifferent = ({ mutant, result }: Outcome): boolean =>
    triedAnyway.includes(mutant) && isJudgedResult(result) && !isNoticedResult(result);
  const different = round.outcomes.filter(isDifferent).map(({ mutant }) => mutant);
  if (different.length === 0) return { ...round, ...foundBefore };
  for (const { file, line, shown } of different)
    say(`${WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS}${file}:${line} ${shown}`);
  const ownRound = { ...round, outcomes: round.outcomes.filter((outcome) => !isDifferent(outcome)) };
  const foundWithNoneTaken = { ...foundBefore, takenAsKept: 0 };
  if (taken.length > MAX_TAKEN_VERDICTS_TRIED_BY_ONE_SHARD)
    return endWithoutTryingTaken({ ...joinRounds([ownRound]), ...foundWithNoneTaken }, taken.length, say);
  say(
    `After a kept verdict that differs, a shard takes none. This one now tries all that was taken, ${taken.length}, and again what differs, ${different.length}.`,
  );
  const toTry = pickWrongChanges(offered, (mutant) => taken.includes(mutant) || different.includes(mutant));
  const roundOfTaken = await tryAll(root, toTry, { ...ways, preparation: undefined });
  return { ...joinRounds([ownRound, roundOfTaken]), ...foundWithNoneTaken };
}
