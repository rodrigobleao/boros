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
  GLOSSARY_PATH,
  KEPT_LOG_DIR,
} from "./constants.ts";
import { everyFileFindings } from "./every-file.ts";
import { describeFinding, type Finding } from "./finding.ts";
import { listPathsGitDoesNotIgnore } from "./git-paths.ts";
import { namesNotCommentsFindings } from "./names-not-comments.ts";

/** Reads the repository from the working directory and runs every check. The checks themselves are pure. */
function collectFindings(): Finding[] {
  const read = (path: string) => readFileSync(path, "utf8");
  const repository = { root: ".", paths: listPathsGitDoesNotIgnore(".") };
  return [
    ...glossaryFindings(read(GLOSSARY_PATH)),
    ...decisionRecordFindings(readdirSync(DECISION_RECORDS_DIR)),
    ...agentGuideFindings(read(AGENT_GUIDE_PATH)),
    ...capabilityFindings(read(CAPABILITIES_PATH)),
    // unobservable: no path is enrolled yet, so no test can see this command leave these checks out
    ...namesNotCommentsFindings(repository, SWEPT_PATH_PREFIXES),
    ...everyFileFindings(repository),
    ...keptLogFindings(
      kindsOfTheLog(),
      repository.paths,
      patchOfChangeUnderReview(".", process.env, KEPT_LOG_DIR),
    ),
  ];
}

const findings = collectFindings();
for (const finding of findings) process.stderr.write(`${describeFinding(finding)}\n\n`);
process.stdout.write(
  findings.length === 0 ? "Repository rules: all hold.\n" : `Repository rules: ${findings.length} broken.\n`,
);
process.exitCode = findings.length === 0 ? EXIT_OK : EXIT_FINDINGS;
