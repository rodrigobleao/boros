import { join } from "node:path";
import { prepareRound, type WaysToPrepare } from "../preparation/preparation.ts";
import { writePreparationPart } from "../preparation/preparation-file.ts";
import { testsOfPart } from "../preparation/preparation-part.ts";
import { commitOfProjectFolder } from "../shared/since.ts";
import {
  type ChangeOfProject,
  findLargeChangeToPrepare,
  LEAST_SIZE_TO_PREPARE_IN_PARTS,
  type SizeOfChange,
} from "./large-change.ts";
import type { PartToPrepare } from "./work-asked.ts";

export async function preparePartOfLargeChange(
  change: ChangeOfProject,
  { part, folder }: PartToPrepare,
  { say, mostCopies }: Omit<WaysToPrepare, "settings">,
  least: SizeOfChange = LEAST_SIZE_TO_PREPARE_IN_PARTS,
): Promise<void> {
  const large = findLargeChangeToPrepare(change, least);
  if (large === undefined) {
    say(
      `Mutation: nothing is prepared in parts for a small change, one with fewer than ${least.wrongChanges} wrong changes or fewer than ${least.testFiles} test files to run: each shard prepares by itself.`,
    );
    return;
  }
  const { root, settings } = change;
  const commit = commitOfProjectFolder(root);
  const tests = testsOfPart(large.tests, part);
  const named = `part ${part.index} of ${part.count} of the preparation`;
  say(`Mutation: ${named} runs ${tests.length} of the ${large.tests.length} test files to run.`);
  const preparation = await prepareRound(root, large.targets, tests, { say, mostCopies, settings });
  const path = join(folder, `part-${part.index}-of-${part.count}.json`);
  writePreparationPart(path, { ...large, commit }, part, preparation);
  say(`Mutation: ${named} is written in ${path}.`);
}
