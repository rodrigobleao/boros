import { readdirSync, readFileSync } from "node:fs";
import { patchOfChangeUnderReview } from "./change-under-review.ts";
import { capabilityFindings } from "./checks/capabilities.ts";
import { agentGuideFindings, decisionRecordFindings, glossaryFindings } from "./checks/docs-limits.ts";
import { keptLogFindings, kindsOfTheLog } from "./checks/kept-log.ts";
import { SWEPT_PATH_PREFIXES } from "./checks/swept.ts";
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
import { namesNotCommentsFindings } from "./names-not-comments.ts";

const FLAG_OF_PREFIXES_READ_AS_IF_SWEPT = "--as-if-swept";

const USAGE = `Usage: pnpm rules [${FLAG_OF_PREFIXES_READ_AS_IF_SWEPT} <prefix or file>...]

Checks the rules of the repository. With ${FLAG_OF_PREFIXES_READ_AS_IF_SWEPT}, the files under each prefix are also
held to the rule of names and no comments, as if they were enrolled in the sweep.
`;

function prefixesReadAsIfSweptOfArguments(commandArguments: readonly string[]): string[] | undefined {
  const [flag, ...prefixes] = commandArguments;
  if (flag === undefined) return [];
  return flag === FLAG_OF_PREFIXES_READ_AS_IF_SWEPT && prefixes.length > 0 ? prefixes : undefined;
}

/** Reads the repository from the working directory and runs every check. The checks themselves are pure. */
function collectFindings(prefixesReadAsIfSwept: readonly string[]): Finding[] {
  const read = (path: string) => readFileSync(path, "utf8");
  const repository = { root: ".", paths: listPathsGitDoesNotIgnore(".") };
  return [
    ...glossaryFindings(read(GLOSSARY_PATH)),
    ...decisionRecordFindings(readdirSync(DECISION_RECORDS_DIR)),
    ...agentGuideFindings(read(AGENT_GUIDE_PATH)),
    ...capabilityFindings(read(CAPABILITIES_PATH)),
    ...namesNotCommentsFindings(repository, SWEPT_PATH_PREFIXES, prefixesReadAsIfSwept),
    ...everyFileFindings(repository),
    ...keptLogFindings(
      kindsOfTheLog(),
      repository.paths,
      patchOfChangeUnderReview(".", process.env, KEPT_LOG_DIR),
    ),
    ...documentFindings(repository),
    ...languageFindings(repository, listMessagesOfCommitsOfHead(repository.root)),
    ...workflowFindingsOfRepository(repository),
    ...dependencyFindingsOfRepository(repository),
    ...threatModelProofFindingsOfRepository(repository),
  ];
}

const prefixesReadAsIfSwept = prefixesReadAsIfSweptOfArguments(process.argv.slice(2));
if (prefixesReadAsIfSwept === undefined) {
  process.stderr.write(USAGE);
  process.exitCode = EXIT_USAGE;
} else {
  const findings = collectFindings(prefixesReadAsIfSwept);
  for (const finding of findings) process.stderr.write(`${describeFinding(finding)}\n\n`);
  process.stdout.write(
    findings.length === 0
      ? "Repository rules: all hold.\n"
      : `Repository rules: ${findings.length} broken.\n`,
  );
  process.exitCode = findings.length === 0 ? EXIT_OK : EXIT_FINDINGS;
}
