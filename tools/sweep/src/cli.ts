import { resolve } from "node:path";
import { readTableOfNames } from "@boros/mutation/proof/table.ts";
import { sweepWithTableOfNames } from "./apply.ts";
import { countForSweep, describeCountForSweep } from "./count.ts";
import { differencesBeyondTable } from "./proof.ts";

const EXIT_OK = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;
const FLAG_OF_COMMIT_BEFORE = "--since";
const COMMIT_BEFORE_BY_DEFAULT = "HEAD";

const USAGE = `Usage: pnpm sweep count <prefix or file>...
       pnpm sweep apply <table>
       pnpm sweep prove <table> [${FLAG_OF_COMMIT_BEFORE} <commit>]

count tells, for the files under the prefixes, how many comments the sweep takes out, which names the
check refuses and which functions are over the limit of lines.
apply renames what the table of names says, by the language service, takes the comments out of the
files under the prefixes of the table, and formats what it changed. Run twice, it changes nothing more.
prove compares the syntax trees of the files with those of the commit (${COMMIT_BEFORE_BY_DEFAULT} unless told),
and fails unless only names of the table changed and only comments left.
`;

function commitBeforeOfArguments(rest: readonly string[]): string | undefined {
  if (rest.length === 0) return COMMIT_BEFORE_BY_DEFAULT;
  const [flag, commit, ...more] = rest;
  return flag === FLAG_OF_COMMIT_BEFORE && commit !== undefined && more.length === 0 ? commit : undefined;
}

function reportRefusals(reasons: readonly string[]): number {
  for (const reason of reasons) process.stderr.write(`${reason}\n`);
  return EXIT_REFUSED;
}

function runSweepCommand(commandArguments: readonly string[]): number {
  const [command, first, ...rest] = commandArguments;
  const root = process.cwd();
  if (command === "count" && first !== undefined) {
    process.stdout.write(describeCountForSweep(countForSweep(root, [first, ...rest])));
    return EXIT_OK;
  }
  if (command === "apply" && first !== undefined && rest.length === 0) {
    const outcome = sweepWithTableOfNames(root, readTableOfNames(resolve(root, first)));
    if (outcome.kind === "refused") return reportRefusals(outcome.reasons);
    process.stdout.write(`Swept: ${outcome.paths.length} files changed.\n`);
    return EXIT_OK;
  }
  const since = commitBeforeOfArguments(rest);
  if (command !== "prove" || first === undefined || since === undefined) {
    process.stderr.write(USAGE);
    return EXIT_USAGE;
  }
  const differences = differencesBeyondTable(root, readTableOfNames(resolve(root, first)), since);
  if (differences.length > 0) return reportRefusals(differences);
  process.stdout.write("Proved: only names of the table changed, and only comments left.\n");
  return EXIT_OK;
}

process.exitCode = runSweepCommand(process.argv.slice(2));
