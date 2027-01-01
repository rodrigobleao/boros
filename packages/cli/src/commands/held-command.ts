import { shortCommitShown } from "../history/history-words.ts";
import type { commitOf } from "../updates/commit.ts";
import { findTrialThatHoldsVersion } from "../updates/held-version.ts";

type HandedToAnyCommand = {
  readonly asked: { readonly dataDir: string };
  readonly parts: { readonly commitOf: typeof commitOf };
};

type CarryOut<Handed> = (handed: Handed) => number | Promise<number>;

export type CommandThatAnswersForTrial<Handed> = { readonly carryOutUnlessHeld: CarryOut<Handed> };

function throwIfVersionIsHeld({ asked, parts }: HandedToAnyCommand): void {
  const trial = findTrialThatHoldsVersion(parts.commitOf(), asked.dataDir);
  if (trial === undefined) return;
  throw new Error(
    `the version just taken, commit ${shortCommitShown(trial.taken)}, is still proving itself: nothing was recorded, and no work was started or ended; ask again in some minutes, or, when no service runs any more, end the trial with boros service install`,
  );
}

export function refusedWhileVersionIsHeld<Handed extends HandedToAnyCommand>(
  carryOut: CarryOut<Handed>,
): CommandThatAnswersForTrial<Handed> {
  return {
    carryOutUnlessHeld: (handed) => {
      throwIfVersionIsHeld(handed);
      return carryOut(handed);
    },
  };
}

export function carriedOutWhileVersionIsHeld<Handed>(
  carryOut: CarryOut<Handed>,
): CommandThatAnswersForTrial<Handed> {
  return { carryOutUnlessHeld: carryOut };
}
