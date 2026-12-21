import { readdirSync, readFileSync } from "node:fs";
import { capabilityFindings } from "./checks/capabilities.ts";
import { agentGuideFindings, decisionRecordFindings, glossaryFindings } from "./checks/docs-limits.ts";
import {
  AGENT_GUIDE_PATH,
  CAPABILITIES_PATH,
  DECISION_RECORDS_DIR,
  EXIT_FINDINGS,
  EXIT_OK,
  GLOSSARY_PATH,
} from "./constants.ts";
import { describeFinding, type Finding } from "./finding.ts";

/** Reads the repository from the working directory and runs every check. The checks themselves are pure. */
function collectFindings(): Finding[] {
  const read = (path: string) => readFileSync(path, "utf8");
  return [
    ...glossaryFindings(read(GLOSSARY_PATH)),
    ...decisionRecordFindings(readdirSync(DECISION_RECORDS_DIR)),
    ...agentGuideFindings(read(AGENT_GUIDE_PATH)),
    ...capabilityFindings(read(CAPABILITIES_PATH)),
  ];
}

const findings = collectFindings();
for (const finding of findings) process.stderr.write(`${describeFinding(finding)}\n\n`);
process.stdout.write(
  findings.length === 0 ? "Repository rules: all hold.\n" : `Repository rules: ${findings.length} broken.\n`,
);
process.exitCode = findings.length === 0 ? EXIT_OK : EXIT_FINDINGS;
