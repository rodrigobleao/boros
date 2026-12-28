import { LINE_THAT_OPENS_REFUSED_LINES } from "@boros/kernel";

export const WHAT_THE_MUTATION_TOOL_SAYS_TO_DO =
  "For each one, make that change by hand, see the tests of its package still pass, and write the test that fails with it. Code that nothing needs is better removed. Only a line that no test can see go wrong may say so, in a comment of its own right above it: `// unobservable: `, the kind of line, and the reason, which a reviewer reads.";

const LINE_OF_PNPM_AFTER_A_FAILURE = "[ELIFECYCLE] Command failed with exit code 1.";
const ERROR_LINE_OF_GITHUB = "##[error]Process completed with exit code 1.";
const CHARS_KEPT_OF_A_LOG = 6_000;
const SHARDS_STARTED = 16;
const WRONG_CHANGES_OF_A_SHARD = 80;

export type RefusingShard = { readonly shard: number; readonly refused: readonly string[] };

function writeClosingLinesOfTool({ shard, refused }: RefusingShard): string[] {
  const made = WRONG_CHANGES_OF_A_SHARD + shard;
  return [
    `Mutation: ${made} wrong changes were made to the lines of this change, one at a time, and a test noticed ${made - refused.length}. Every one has to be noticed.`,
    "Every test run was given the same seed: `BOROS_MUTATION_SEED=1`.",
    `The work is refused: ${refused.length} went unnoticed.`,
    WHAT_THE_MUTATION_TOOL_SAYS_TO_DO,
    LINE_THAT_OPENS_REFUSED_LINES,
    ...refused,
    LINE_OF_PNPM_AFTER_A_FAILURE,
  ];
}

export function keepEndOfLog(lines: readonly string[]): string {
  return `${[...lines, ERROR_LINE_OF_GITHUB].join("\n")}\n`.slice(-CHARS_KEPT_OF_A_LOG);
}

export function writeLogOfShard(shard: RefusingShard): string {
  const tried = Array.from({ length: 200 }, (_, index) => `${index + 1} wrong changes tried so far.`);
  return keepEndOfLog([
    ...tried,
    "Every wrong change that no test noticed:",
    ...shard.refused,
    "",
    ...writeClosingLinesOfTool(shard),
  ]);
}

export function writeLogOfMutationJob(shards: readonly RefusingShard[]): string {
  const numbers = shards.map(({ shard }) => shard).join(" ");
  const script = Array.from({ length: 60 }, (_, index) => `  line ${index + 1} of the script of the job`);
  return keepEndOfLog([
    ...script,
    `The mutation gate refused this change in these of its ${SHARDS_STARTED} shards: ${numbers}.`,
    ...shards.flatMap((refusing) => [
      "",
      `Shard ${refusing.shard} of ${SHARDS_STARTED}:`,
      ...writeClosingLinesOfTool(refusing),
    ]),
  ]);
}
