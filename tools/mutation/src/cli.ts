import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { VARIABLE_OF_WRONG_CHANGES } from "@boros/kernel";
import {
  EXIT_COULD_NOT_TELL,
  EXIT_OK,
  EXIT_REFUSED,
  KEPT_VERDICTS_FOR_EACH_TRIED_ANYWAY,
  MAX_MUTANTS,
  MAX_TAKEN_VERDICTS_TRIED_BY_ONE_SHARD,
  MIN_SHARDS_NEEDED,
  MIN_TEST_FILES_TO_PREPARE_IN_PARTS,
  MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS,
  PATCH_VARIABLE,
  WRONG_CHANGES_FOR_EACH_SHARD,
} from "./constants.ts";
import { FOLDER_OF_KEPT_VERDICTS } from "./kept/kept-verdicts.ts";
import { takeKeptVerdicts } from "./kept/taken-verdicts.ts";
import { leftToTry } from "./proof/swept.ts";
import { isInsideARun } from "./runs/inside-a-run.ts";
import type { Outcome, Round } from "./runs/outcome.ts";
import { writeOutcomesFile } from "./runs/outcomes-file.ts";
import { refuseUnfit } from "./shards/fit.ts";
import type { ChangeOfProject } from "./shards/large-change.ts";
import {
  type OfferToShare,
  sayNeededShards,
  WORDS_BEFORE_COUNT_LEFT_TO_TRY,
  WORDS_BEFORE_COUNT_OF_WRONG_CHANGES,
  WORDS_BEFORE_NEEDED_SHARDS,
} from "./shards/needed-shards.ts";
import { preparePartOfLargeChange } from "./shards/prepare-part.ts";
import {
  type DealtByTime,
  dealToPreparedShard,
  NAME_OF_SPLIT_BY_HASH,
  WORDS_BEFORE_NAME_OF_SPLIT,
} from "./shards/prepared-shard.ts";
import { readWrongChangesToTryAgain, tryNamedWrongChangesAgain } from "./shards/round-again.ts";
import {
  type FoundBeforeRound,
  type KeptVerdictsOfChange,
  tryShareBesideKeptVerdicts,
  WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS,
} from "./shards/round-with-kept-verdicts.ts";
import { type Shard, targetsAskedOfShard } from "./shards/shard.ts";
import { workAskedByOptions } from "./shards/work-asked.ts";
import { readPatch } from "./shared/patch.ts";
import { SETTINGS_FILE, settingsOf } from "./shared/settings.ts";
import { patchSince } from "./shared/since.ts";
import { describeTakenVerdicts } from "./verdict/closing-lines.ts";
import { countIn, limited, offeredIn, touchedBy } from "./verdict/offer.ts";
import { type Found, nothingTriedOf, reportOf, verdictOf } from "./verdict/verdict.ts";

const USAGE = `Usage: pnpm mutation [--since <commit>] [--patch <file>] [--root <folder>] [--most <n>] [--copies <n>]
                     [--shard <i>/<n>]
                     [--outcomes <file>]
                     [--prepare <i>/<n>] [--prepared <folder>]
                     [--needed-of <n> [--prepared <folder>]]
                     [--again]

Makes wrong changes to the lines that a change adds or rewrites, one at a time, and runs the tests of
the package each one is in. It fails when a test does not notice one of them.

The wrong changes are: a condition taken as true and as false; a limit moved by one; one sign for
another, between two values or before one; a \`!\`, a statement, an argument, a field, an entry or a
\`case\` left out; the stand-in after \`??\` left out, and \`?.\` made plain; \`filter\` left out, \`some\`
for \`every\` and \`min\` for \`max\`; a constraint of a schema left out, and a strict object made loose;
an anchor of a pattern left out, and a class of it turned around; a text cut in half or emptied.

The change is read from the file that --patch names, or from the file that the variable
${PATCH_VARIABLE} names, which boros sets for the gates of a stream. With --since, the change is
what the files of the folder hold now compared with where they left that commit.

--most tries at most that many wrong changes, spread evenly over the change, and refuses the work
when it left some out. --copies is how many are tried at the same time, each in a copy of the files.

--shard i/n splits the wrong changes into n parts, the same way on every machine, and tries only
part i: the change passes when every part passes. --most counts over the whole change, so a change
too large for it is refused in every part.

--prepare i/n --prepared <folder> tries nothing. It runs part i of the test files on the code as it
is, to see which code each one runs, and writes what it saw in that folder, for the shards. Make as
many parts as there are shards, of the same change and with the same --most.

--shard i/n --prepared <folder> uses the n parts in that folder: it runs no test file on the code as
it is, and takes its wrong changes by the time their tests are expected to take. When a part is
missing, cut short, or made for another commit or another change, it says why in one line, uses none
of them, prepares by itself and takes its wrong changes as without --prepared.

A small change has fewer than ${MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS} wrong changes to try, or fewer than ${MIN_TEST_FILES_TO_PREPARE_IN_PARTS} test files to run: --prepare says
so and writes nothing, and each shard prepares by itself.

With --prepared, a shard prints one line that names its split: "${WORDS_BEFORE_NAME_OF_SPLIT}"
and the name of the joined preparation, or "${NAME_OF_SPLIT_BY_HASH}". The shards count together only when all of
them name the same split.

With --prepared, a shard also keeps the verdict of each wrong change that a test noticed, in the
folder ${FOLDER_OF_KEPT_VERDICTS} inside that folder, unless ${SETTINGS_FILE} holds "keptVerdicts": false. Every call
with --prepared first takes the verdicts kept there whose wrong change, files, lock and settings are
what they were: these wrong changes count as noticed, and only the others are left to try. Hand every
call of one round the same kept verdicts, as they were before its first shard started.

One in ${KEPT_VERDICTS_FOR_EACH_TRIED_ANYWAY} of the verdicts that could be taken, rounded up, is tried anyway, with what is left. When no
test notices such a wrong change, its shard says so: "${WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS}" and the place. It then
takes no kept verdict and tries all that the round had taken. When that is more than ${MAX_TAKEN_VERDICTS_TRIED_BY_ONE_SHARD}, it ends with ${EXIT_COULD_NOT_TELL},
or with ${EXIT_REFUSED} when its own share is refused.

--needed-of n tries nothing, prepares nothing and starts no test. It says how many of the n shards
that a pipeline started the change needs: one for each ${WRONG_CHANGES_FOR_EACH_SHARD} wrong changes, rounded up, at least ${MIN_SHARDS_NEEDED} and at
most n. It counts what the change offers before --most leaves any out. It prints two lines, each with
its number at the end: "${WORDS_BEFORE_COUNT_OF_WRONG_CHANGES}" and "${WORDS_BEFORE_NEEDED_SHARDS}".
With --prepared <folder>, it counts the shards from what the verdicts kept there leave to try, and when
they spare any, a line between the two says how many are left: "${WORDS_BEFORE_COUNT_LEFT_TO_TRY}".
The needed shards are then called with --shard i/needed and --prepare i/needed: --needed-of does not
go with --shard or --prepare in one call.

--again makes only the wrong changes that a refusal named, against named test files alone. It reads
both from the variable ${VARIABLE_OF_WRONG_CHANGES}, as JSON:
{"refusedLines":[{"path":"...","line":1,"wrong":"..."}],"changedPaths":["..."]}
Of the changed paths it runs the ones that are tests, first on the code as it is. It ends with ${EXIT_OK}
when each wrong change is noticed, with ${EXIT_REFUSED} when one is not, and with ${EXIT_COULD_NOT_TELL}, saying why, when it cannot
tell. It does not go with --since, --patch, --shard, --prepare, --prepared or --needed-of.

Inside a run of boros, the test files that ${SETTINGS_FILE} names under notInARun are not run.

--outcomes writes every wrong change that was tried, with its file, its line, what was done and its
result, to that file as JSON: an empty list when none was tried, and no file when nothing can be told.

It works on the project in the folder it is started in, or in the one that --root names: a package
or a workspace of packages, in TypeScript, with tests that vitest runs. In a project other than the
one this tool is kept in, it is started as node <where the tool is kept>/src/cli.ts. What it does
not find by itself, the project tells in ${SETTINGS_FILE}: the README beside the tool says how.`;

const NOTHING_TRIED: Round = { outcomes: [], failing: [], unheld: [], notRun: [] };

const MS_PER_SECOND = 1_000;

const OPTIONS = {
  since: { type: "string" },
  patch: { type: "string" },
  root: { type: "string" },
  most: { type: "string" },
  copies: { type: "string" },
  shard: { type: "string" },
  prepare: { type: "string" },
  prepared: { type: "string" },
  "needed-of": { type: "string" },
  outcomes: { type: "string" },
  again: { type: "boolean" },
} as const;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** A count that was given on the command line: a whole number above zero. Nothing, when none was given. */
function countFrom(given: string | undefined): number | undefined {
  if (given === undefined) return undefined;
  const count = Number(given);
  if (!Number.isInteger(count) || count < 1)
    throw new Error(`${given} is not a count: give a whole number above zero.`);
  return count;
}

/** The change to judge, as a patch: from the file that was named, or worked out from a commit. */
function patchFrom(root: string, values: { since?: string; patch?: string }): string | undefined {
  const named = values.patch ?? process.env[PATCH_VARIABLE];
  if (named !== undefined) return readFileSync(named, "utf8");
  return values.since === undefined ? undefined : patchSince(root, values.since);
}

function writeOutcomesWhenAsked(path: string | undefined, outcomes: readonly Outcome[]): void {
  if (path !== undefined) writeOutcomesFile(path, outcomes);
}

/** Says what was found, and answers how the tool ends for it. */
function sayVerdictForExitCode(found: Found, outcomesPath: string | undefined): number {
  writeOutcomesWhenAsked(outcomesPath, found.outcomes);
  const verdict = verdictOf(found);
  say(reportOf(verdict));
  return verdict.passes ? EXIT_OK : EXIT_REFUSED;
}

function sayNeededShardsForExitCode(offer: OfferToShare, outcomesPath: string | undefined): number {
  sayNeededShards(offer, say);
  writeOutcomesWhenAsked(outcomesPath, []);
  return EXIT_OK;
}

async function tryAgainForExitCode(
  root: string,
  mostCopies: number | undefined,
  outcomesPath: string | undefined,
): Promise<number> {
  const asked = readWrongChangesToTryAgain(process.env[VARIABLE_OF_WRONG_CHANGES]);
  const ways = { say, mostCopies, settings: settingsOf(root), insideARun: isInsideARun(process.env) };
  const outcomes = await tryNamedWrongChangesAgain(root, asked, ways);
  const nothingElse = { excused: [], unkinded: [], lines: 0, notTried: 0, takenAsKept: 0 };
  return sayVerdictForExitCode({ ...NOTHING_TRIED, ...nothingElse, outcomes }, outcomesPath);
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: OPTIONS });
  const root = resolve(values.root ?? ".");
  const most = countFrom(values.most) ?? MAX_MUTANTS;
  const mostCopies = countFrom(values.copies);
  const work = workAskedByOptions(values);
  if (work.kind === "try again") return tryAgainForExitCode(root, mostCopies, values.outcomes);
  const patch = patchFrom(root, values);
  if (patch === undefined) {
    process.stderr.write(`${USAGE}\n`);
    return EXIT_COULD_NOT_TELL;
  }
  const settings = settingsOf(root);
  const read = readPatch(patch);
  refuseUnfit(root, settings, [...read.added.keys()]);
  const { lines: left, proven } = leftToTry(root, read, settings);
  if (proven > 0)
    say(`Mutation: changed lines left out, since the proof of the sweep covers them: ${proven}.`);
  const { targets: offered, excused, unkinded, lines } = offeredIn(root, left, settings);
  const project = { root, patch, settings, insideARun: isInsideARun(process.env) };
  const { left: toTry, ...kept } = takeKeptVerdicts({ ...project, offered }, values.prepared);
  const takenAsKept = kept.taken.length;
  if (work.kind === "count the needed shards") {
    const offer = { wrongChanges: countIn(offered), startedShards: work.startedShards, takenAsKept };
    return sayNeededShardsForExitCode(offer, values.outcomes);
  }
  const targets = limited(toTry, most);
  const notTried = countIn(toTry) - countIn(targets);
  const change = { ...project, targets };
  if (work.kind === "prepare a part") {
    await preparePartOfLargeChange(change, work, { say, mostCopies });
    writeOutcomesWhenAsked(values.outcomes, []);
    return EXIT_OK;
  }
  const dealt = work.kind === "try" ? undefined : dealToPreparedShard(change, work, say);
  if (targets.length === 0 && excused.length === 0) {
    writeOutcomesWhenAsked(values.outcomes, []);
    say(nothingTriedOf(touchedBy(read, settings)));
    return EXIT_OK;
  }
  const { shard } = work;
  return tryShardForExitCode(
    change,
    { excused, unkinded, lines, notTried, takenAsKept },
    { values, shard, dealt, mostCopies, kept: { ...kept, offered } },
  );
}

type ShardToTry = {
  readonly values: { readonly outcomes?: string | undefined; readonly prepared?: string | undefined };
  readonly shard: Shard | undefined;
  readonly dealt: DealtByTime | undefined;
  readonly mostCopies: number | undefined;
  readonly kept: KeptVerdictsOfChange;
};

async function tryShardForExitCode(
  { root, targets, settings, insideARun }: ChangeOfProject,
  foundBefore: FoundBeforeRound,
  { values, shard, dealt, mostCopies, kept }: ShardToTry,
): Promise<number> {
  const untried = { ...NOTHING_TRIED, ...foundBefore };
  if (targets.length === 0) return sayVerdictForExitCode(untried, values.outcomes);
  const passesAsWhole = verdictOf(untried).passes;
  const asked = targetsAskedOfShard(targets, shard, !passesAsWhole, dealt?.targets);
  say(asked.startLine);
  if (asked.targets.length === 0) {
    for (const line of describeTakenVerdicts(foundBefore.takenAsKept, 0)) say(line);
    writeOutcomesWhenAsked(values.outcomes, []);
    return passesAsWhole ? EXIT_OK : EXIT_REFUSED;
  }
  const started = performance.now();
  const preparation = dealt?.preparation;
  const ways = { say, mostCopies, settings, insideARun, preparation, preparedFolder: values.prepared };
  const found = await tryShareBesideKeptVerdicts(root, asked.targets, kept, foundBefore, ways);
  say(`The round took ${Math.round((performance.now() - started) / MS_PER_SECOND)} s.\n`);
  return sayVerdictForExitCode(found, values.outcomes);
}

/**
 * Whatever keeps the tool from judging is said as it is, and is no verdict: nothing is refused and
 * nothing is passed. A gate that ends this way did not say that the work is wrong.
 */
async function ended(): Promise<number> {
  try {
    return await main();
  } catch (error) {
    say(`Mutation: nothing can be told. ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_COULD_NOT_TELL;
  }
}

process.exitCode = await ended();
