import type { CodeOfBoros, PathsChangedInBoros } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { git } from "../shared/git.ts";
import { pathsChangedBetween } from "./changes.ts";

const GIT_STATUS_OF_NO = 1;
// why: some versions of git say "not a git repository: <path>" of a checkout whose repository is gone, which is a failure; held by "fails, and does not take it for no checkout, when git fails with words close to the ones it has for that: %s"
const GIT_WORDS_OUTSIDE_CHECKOUT = "not a git repository (or any";
// why: git says those words in the language of the machine unless it is told otherwise; held by "cannot tell when boros runs from no checkout, also where git speaks another language"
const GIT_IN_ENGLISH = { LC_ALL: "C" };

export class CheckoutOfBoros implements CodeOfBoros {
  private readonly folder: string;

  constructor(folder: string) {
    this.folder = folder;
  }

  async pathsChangedInBoros(stoppedUnder: CommitId, running: CommitId): Promise<PathsChangedInBoros> {
    const canTell =
      (await this.answersYes(["cat-file", "-e", stoppedUnder])) &&
      (await this.answersYes(["cat-file", "-e", running])) &&
      (await this.answersYes(["merge-base", "--is-ancestor", stoppedUnder, running]));
    if (!canTell) return { kind: "cannot_tell" };
    return { kind: "told", paths: await pathsChangedBetween(this.folder, stoppedUnder, running) };
  }

  // why: isAncestor takes a git that failed for a no, and nobody would be told why the streams stay stopped; held by "fails with what git said when git fails at one of its questions: %s"
  private async answersYes(question: readonly string[]): Promise<boolean> {
    const { ok, status, output } = await git(this.folder, question, undefined, GIT_IN_ENGLISH);
    if (ok) return true;
    if (status === GIT_STATUS_OF_NO || output.includes(GIT_WORDS_OUTSIDE_CHECKOUT)) return false;
    throw new Error(`git ${question.join(" ")} failed in ${this.folder}: ${output}`);
  }
}
