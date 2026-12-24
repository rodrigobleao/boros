import { checkMatchedNothingFindings } from "./checks/matched-nothing.ts";
import {
  FILES_WRITTEN_BY_PROGRAMS_FROM_OUTSIDE,
  languageFindingsOfCommit,
  languageFindingsOfFile,
  PATH_OF_THE_LIST_OF_WORDS,
  TESTS_THAT_HOLD_WORDS_OF_ANOTHER_LANGUAGE,
} from "./checks/one-language.ts";
import type { Finding } from "./finding.ts";
import type { CommitMessage } from "./git-commits.ts";
import { type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";

const FILES_THAT_HOLD_WORDS_OF_ANOTHER_LANGUAGE_ON_PURPOSE = [
  PATH_OF_THE_LIST_OF_WORDS,
  ...TESTS_THAT_HOLD_WORDS_OF_ANOTHER_LANGUAGE,
  ...FILES_WRITTEN_BY_PROGRAMS_FROM_OUTSIDE,
];

/** Every file of the repository and every message of a commit is in English. */
export function languageFindings(repository: RepositoryFiles, commits: readonly CommitMessage[]): Finding[] {
  const paths = repository.paths.filter(
    (path) => !FILES_THAT_HOLD_WORDS_OF_ANOTHER_LANGUAGE_ON_PURPOSE.includes(path),
  );
  return [
    ...checkMatchedNothingFindings("boros/one-language", "**", paths),
    ...paths.flatMap((path) =>
      languageFindingsOfFile({ path, text: readTextOfRepositoryFile(repository, path) }),
    ),
    ...commits.flatMap(languageFindingsOfCommit),
  ];
}
