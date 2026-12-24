import { pathMentionFindings, scriptMentionFindings, testMentionFindings } from "./checks/doc-paths.ts";
import { decisionRecordLengthFindings } from "./checks/docs-limits.ts";
import { BIOME_CONFIGURATION_PATH } from "./checks/function-size-list.ts";
import {
  FIXTURE_CONFIGURATION_PATH,
  LINT_RULES_README_PATH,
  lintRuleRegisteredFindings,
} from "./checks/lint-rules-registered.ts";
import { checkMatchedNothingFindings } from "./checks/matched-nothing.ts";
import { isDocumentPath } from "./checks/release-names.ts";
import { AGENT_GUIDE_PATH, DECISION_RECORDS_DIR } from "./constants.ts";
import type { Finding } from "./finding.ts";
import { type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";

export const THREAT_MODEL_PATH = "docs/threat-model.md";
export const ROOT_PACKAGE_PATH = "package.json";

const FOLDER_OF_DECISION_RECORDS = `${DECISION_RECORDS_DIR}/`;

function readTextIfInRepository(repository: RepositoryFiles, path: string): string | undefined {
  return repository.paths.includes(path) ? readTextOfRepositoryFile(repository, path) : undefined;
}

function guideAndThreatModelFindings(repository: RepositoryFiles): Finding[] {
  const guide = readTextIfInRepository(repository, AGENT_GUIDE_PATH);
  const rootPackageJson = readTextIfInRepository(repository, ROOT_PACKAGE_PATH);
  const threatModel = readTextIfInRepository(repository, THREAT_MODEL_PATH);
  return [
    ...(guide === undefined
      ? []
      : scriptMentionFindings({ path: AGENT_GUIDE_PATH, text: guide }, rootPackageJson ?? "{}")),
    ...(threatModel === undefined
      ? []
      : testMentionFindings({ path: THREAT_MODEL_PATH, text: threatModel }, repository.paths)),
  ];
}

/** What the documents of the repository name: paths, scripts, tests and lint rules, and the length of a record. */
export function documentFindings(repository: RepositoryFiles): Finding[] {
  const documents = repository.paths
    .filter(isDocumentPath)
    .map((path) => ({ path, text: readTextOfRepositoryFile(repository, path) }));
  const decisionRecords = documents
    .filter((document) => document.path.startsWith(FOLDER_OF_DECISION_RECORDS))
    .map((document) => ({
      name: document.path.slice(FOLDER_OF_DECISION_RECORDS.length),
      text: document.text,
    }));
  return [
    ...checkMatchedNothingFindings(
      "boros/doc-path",
      "**/*.md",
      documents.map((document) => document.path),
    ),
    ...documents.flatMap((document) => pathMentionFindings(document, repository.paths)),
    ...guideAndThreatModelFindings(repository),
    ...decisionRecordLengthFindings(decisionRecords),
    ...lintRuleRegisteredFindings({
      repositoryPaths: repository.paths,
      biomeConfigurationJson: readTextIfInRepository(repository, BIOME_CONFIGURATION_PATH) ?? "{}",
      fixtureConfigurationJson: readTextIfInRepository(repository, FIXTURE_CONFIGURATION_PATH) ?? "{}",
      lintRulesReadme: readTextIfInRepository(repository, LINT_RULES_README_PATH) ?? "",
    }),
  ];
}
