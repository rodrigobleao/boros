export type IssueWithBlocks = {
  readonly number: number;
  readonly blockedAtForge: readonly number[];
  readonly blockedByAnswer: readonly number[];
};

export type NumbersOfEachIssue = ReadonlyMap<number, ReadonlySet<number>>;

const NONE: ReadonlySet<number> = new Set();

const orderNumbers = (numbers: Iterable<number>): number[] => [...numbers].sort((one, other) => one - other);

export const listNextNumbers = (number: number, next: NumbersOfEachIssue): ReadonlySet<number> =>
  next.get(number) ?? NONE;

export function followNumbers(start: number, next: NumbersOfEachIssue): ReadonlySet<number> {
  const reached = new Set(listNextNumbers(start, next));
  for (const number of reached) for (const each of listNextNumbers(number, next)) reached.add(each);
  return reached;
}

export function leaveOutAnswersThatCloseCircle(issues: readonly IssueWithBlocks[]): NumbersOfEachIssue {
  const everyBlock: NumbersOfEachIssue = new Map(
    issues.map(({ number, blockedAtForge, blockedByAnswer }) => [
      number,
      new Set([...blockedAtForge, ...blockedByAnswer]),
    ]),
  );
  const closesCircle = (blocker: number, blocked: number) =>
    blocker === blocked || followNumbers(blocker, everyBlock).has(blocked);
  return new Map(
    issues.map(({ number, blockedAtForge, blockedByAnswer }) => {
      const kept = blockedByAnswer.filter((blocker) => !closesCircle(blocker, number));
      return [number, new Set(orderNumbers([...blockedAtForge, ...kept]))];
    }),
  );
}

export function turnBlocksAround(blockers: NumbersOfEachIssue): NumbersOfEachIssue {
  const blockedByEach = new Map<number, Set<number>>();
  for (const [blocked, itsBlockers] of blockers) {
    for (const blocker of itsBlockers) {
      blockedByEach.set(blocker, (blockedByEach.get(blocker) ?? new Set()).add(blocked));
    }
  }
  return blockedByEach;
}

export function findCircles(blockers: NumbersOfEachIssue): number[][] {
  const circles: number[][] = [];
  for (const number of orderNumbers(blockers.keys())) {
    if (circles.some((circle) => circle.includes(number))) continue;
    const reached = followNumbers(number, blockers);
    if (!reached.has(number)) continue;
    circles.push(orderNumbers([...reached].filter((each) => followNumbers(each, blockers).has(number))));
  }
  return circles;
}
