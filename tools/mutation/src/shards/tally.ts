import { EXIT_COULD_NOT_TELL, EXIT_OK } from "../constants.ts";
import { type TallyRow, tallyOutcomesUnderFolders } from "./tally-outcomes.ts";

function markdownTableOfTally(rows: readonly TallyRow[]): string {
  const total: TallyRow = {
    file: "Total",
    tried: rows.reduce((sum, { tried }) => sum + tried, 0),
    notNoticed: rows.reduce((sum, { notNoticed }) => sum + notNoticed, 0),
  };
  return [
    "| File | Tried | Not noticed |",
    "| --- | ---: | ---: |",
    ...[...rows, total].map(({ file, tried, notNoticed }) => `| ${file} | ${tried} | ${notNoticed} |`),
  ].join("\n");
}

function printTallyForExitCode(folders: readonly string[]): number {
  const tally = tallyOutcomesUnderFolders(folders);
  if (tally.kind === "uncounted") {
    process.stderr.write(`${tally.reason}\n`);
    return EXIT_COULD_NOT_TELL;
  }
  process.stdout.write(`Outcome files read: ${tally.filesRead}\n\n${markdownTableOfTally(tally.rows)}\n`);
  return EXIT_OK;
}

process.exitCode = printTallyForExitCode(process.argv.slice(2));
