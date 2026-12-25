import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { EXIT_COULD_NOT_TELL, EXIT_OK, EXIT_REFUSED, MAX_MUTANTS, PATCH_VARIABLE } from "./constants.ts";
import { refuseUnfit } from "./fit.ts";
import { isInsideARun } from "./inside-a-run.ts";
import { countIn, limited, offeredIn, touchedBy } from "./offer.ts";
import type { Outcome, Round } from "./outcome.ts";
import { writeOutcomesFile } from "./outcomes-file.ts";
import { readPatch } from "./patch.ts";
import { tryAll } from "./round.ts";
import { SETTINGS_FILE, settingsOf } from "./settings.ts";
import { shardFromOption, targetsAskedOfShard } from "./shard.ts";
import { patchSince } from "./since.ts";
import { leftToTry } from "./swept.ts";
import { type Found, nothingTriedOf, reportOf, verdictOf } from "./verdict.ts";

const USAGE = `Usage: pnpm mutation [--since <commit>] [--patch <file>] [--root <folder>] [--most <n>] [--copies <n>]
                     [--shard <i>/<n>]
                     [--outcomes <file>]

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
  outcomes: { type: "string" },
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

async function main(): Promise<number> {
  const { values } = parseArgs({ options: OPTIONS });
  const root = resolve(values.root ?? ".");
  const most = countFrom(values.most) ?? MAX_MUTANTS;
  const mostCopies = countFrom(values.copies);
  const shard = shardFromOption(values.shard);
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
  const targets = limited(offered, most);
  const notTried = countIn(offered) - countIn(targets);
  if (targets.length === 0 && excused.length === 0) {
    writeOutcomesWhenAsked(values.outcomes, []);
    say(nothingTriedOf(touchedBy(read, settings)));
    return EXIT_OK;
  }
  const untried = { ...NOTHING_TRIED, excused, unkinded, lines, notTried };
  if (targets.length === 0) return sayVerdictForExitCode(untried, values.outcomes);
  const passesAsWhole = verdictOf(untried).passes;
  const asked = targetsAskedOfShard(targets, shard, !passesAsWhole);
  say(asked.startLine);
  if (asked.targets.length === 0) {
    writeOutcomesWhenAsked(values.outcomes, []);
    return passesAsWhole ? EXIT_OK : EXIT_REFUSED;
  }
  const started = performance.now();
  const insideARun = isInsideARun(process.env);
  const round = await tryAll(root, asked.targets, { say, mostCopies, settings, insideARun });
  say(`The round took ${Math.round((performance.now() - started) / MS_PER_SECOND)} s.\n`);
  return sayVerdictForExitCode({ ...round, excused, unkinded, lines, notTried }, values.outcomes);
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
