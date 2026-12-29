import { readdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import {
  PATCH_VARIABLE,
  patchOfChangeUnderReview,
  TRUNK_AS_THE_FORGE_GAVE_IT,
} from "./change-under-review.ts";
import {
  AGENT_GUIDE_PATH,
  CAPABILITIES_PATH,
  DECISION_RECORDS_DIR,
  EXIT_FINDINGS,
  EXIT_OK,
  EXIT_USAGE,
  GLOSSARY_PATH,
  KEPT_LOG_DIR,
} from "./constants.ts";
import { capabilityFindings } from "./documents/capabilities.ts";
import { agentGuideFindings, decisionRecordFindings, glossaryFindings } from "./documents/docs-limits.ts";
import { documentFindings } from "./documents.ts";
import { everyFileFindings } from "./every-file.ts";
import { describeFinding, type Finding } from "./finding.ts";
import {
  dependencyFindingsOfRepository,
  threatModelProofFindingsOfRepository,
  workflowFindingsOfRepository,
} from "./forge-guards.ts";
import { listMessagesOfCommitsOfHead } from "./git-commits.ts";
import { listPathsGitDoesNotIgnore } from "./git-paths.ts";
import { languageFindings } from "./language.ts";
import { SWEPT_LIST_PATH, SWEPT_PATH_PREFIXES } from "./names/swept.ts";
import { namesNotCommentsFindings } from "./names-not-comments.ts";
import {
  type FolderOfRecordedLines,
  folderOfRecordedLine,
  keptLogFindings,
  kindsOfTheLog,
  type RecordedLine,
} from "./repository/kept-log.ts";
import { type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";

const FLAG_OF_PREFIXES_READ_AS_IF_SWEPT = "--as-if-swept";

const FOLDER_OF_THE_WHOLE_REPOSITORY = ".";

const NOTICE_OF_NO_CHANGE_UNDER_REVIEW = `No change under review: ${PATCH_VARIABLE} names no patch and git finds no ${TRUNK_AS_THE_FORGE_GAVE_IT} to compare with. The rule of names and no comments holds only for the prefixes swept in ${SWEPT_LIST_PATH}, not for the lines a change adds elsewhere.\n\n`;

const USAGE = `Usage: pnpm rules [${FLAG_OF_PREFIXES_READ_AS_IF_SWEPT} <prefix or file>...]

Checks the rules of the repository. With ${FLAG_OF_PREFIXES_READ_AS_IF_SWEPT}, the files under each prefix are also
held to the rule of names and no comments, as if they were enrolled in the sweep.
`;

const TopLevelKeysSchema = z.record(z.string(), z.unknown()).transform((fields) => Object.keys(fields));

const SCHEMA_OF_THE_KEYS_HELD_IN_EACH_FOLDER = {
  events: z.object({ body: TopLevelKeysSchema }).transform(({ body }) => body),
  commands: TopLevelKeysSchema,
  effects: TopLevelKeysSchema,
} as const;

function readRecordedLine(
  repository: RepositoryFiles,
  path: string,
  folder: FolderOfRecordedLines,
): RecordedLine {
  try {
    const written: unknown = JSON.parse(readTextOfRepositoryFile(repository, path));
    return { status: "read", path, keys: SCHEMA_OF_THE_KEYS_HELD_IN_EACH_FOLDER[folder].parse(written) };
  } catch (error) {
    return { status: "unread", path, why: String(error) };
  }
}

function readRecordedLinesOfRepository(repository: RepositoryFiles): RecordedLine[] {
  return repository.paths.flatMap((path) => {
    const folder = folderOfRecordedLine(path);
    return folder === undefined ? [] : [readRecordedLine(repository, path, folder)];
  });
}

function prefixesAskedAsIfSwept(commandArguments: readonly string[]): string[] | undefined {
  const [flag, ...prefixes] = commandArguments;
  if (flag === undefined) return [];
  return flag === FLAG_OF_PREFIXES_READ_AS_IF_SWEPT && prefixes.length > 0 ? prefixes : undefined;
}

/** Reads the repository from the working directory and runs every check. The checks themselves are pure. */
function collectFindings(prefixesReadAsIfSwept: readonly string[], patchOfChange?: string): Finding[] {
  const read = (path: string) => readFileSync(path, "utf8");
  const repository = { root: ".", paths: listPathsGitDoesNotIgnore(".") };
  return [
    ...glossaryFindings(read(GLOSSARY_PATH)),
    ...decisionRecordFindings(readdirSync(DECISION_RECORDS_DIR)),
    ...agentGuideFindings(read(AGENT_GUIDE_PATH)),
    ...capabilityFindings(read(CAPABILITIES_PATH)),
    ...namesNotCommentsFindings(repository, SWEPT_PATH_PREFIXES, prefixesReadAsIfSwept, patchOfChange),
    ...everyFileFindings(repository),
    ...keptLogFindings(
      kindsOfTheLog(),
      readRecordedLinesOfRepository(repository),
      patchOfChangeUnderReview(".", process.env, KEPT_LOG_DIR),
    ),
    ...documentFindings(repository),
    ...languageFindings(repository, listMessagesOfCommitsOfHead(repository.root)),
    ...workflowFindingsOfRepository(repository),
    ...dependencyFindingsOfRepository(repository),
    ...threatModelProofFindingsOfRepository(repository),
  ];
}

const prefixesReadAsIfSwept = prefixesAskedAsIfSwept(process.argv.slice(2));
if (prefixesReadAsIfSwept === undefined) {
  process.stderr.write(USAGE);
  process.exitCode = EXIT_USAGE;
} else {
  const patchOfChange = patchOfChangeUnderReview(".", process.env, FOLDER_OF_THE_WHOLE_REPOSITORY);
  if (patchOfChange === undefined) process.stderr.write(NOTICE_OF_NO_CHANGE_UNDER_REVIEW);
  const findings = collectFindings(prefixesReadAsIfSwept, patchOfChange);
  for (const finding of findings) process.stderr.write(`${describeFinding(finding)}\n\n`);
  process.stdout.write(
    findings.length === 0
      ? "Repository rules: all hold.\n"
      : `Repository rules: ${findings.length} broken.\n`,
  );
  process.exitCode = findings.length === 0 ? EXIT_OK : EXIT_FINDINGS;
}
