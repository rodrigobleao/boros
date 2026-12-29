import { filesIn } from "../runs/tree.ts";
import { named, SETTINGS_FILE, type Settings } from "../shared/settings.ts";
import { isNotRead, isTried } from "../verdict/offer.ts";

/** What stands between the entries of a list. */
const BETWEEN = ", ";

/**
 * Fails, saying why and what to do, for a project or a change that this tool cannot judge: a
 * project with no code that it reads, or no test that it would run, and a change to code that it
 * does not read. Each of them would pass otherwise, with no wrong change tried at all.
 */
export function refuseUnfit(root: string, settings: Settings, changed: readonly string[]): void {
  const files = filesIn(root, "", settings.notCopied);
  if (!files.some((file) => isTried(file, settings))) {
    throw new Error(
      `No file of this project holds code to try: TypeScript, in files that end in .ts, under ${settings.sources.join(BETWEEN)}. A project in JavaScript is not one that this tool can judge. When the code is in other folders, name them under "sources" in ${SETTINGS_FILE}.`,
    );
  }
  if (!files.some((file) => named(file, settings.tests))) {
    throw new Error(
      `No test file was found in this project: one is named ${settings.tests.join(BETWEEN)}, and vitest runs it. When the tests are named another way, say how under "tests" in ${SETTINGS_FILE}. Tests of another runner are not ones that this tool can run.`,
    );
  }
  const notRead = changed.filter((file) => isNotRead(file, settings));
  if (notRead.length > 0) {
    throw new Error(
      `The change touches code that this tool does not read: ${notRead.join(BETWEEN)}. It reads TypeScript in files that end in .ts, and nobody would try a wrong change to these. First move that code into files that end in .ts, so that its lines are tried. Whether code of the project is judged at all is for its owner to say, and not for a change to.`,
    );
  }
}
