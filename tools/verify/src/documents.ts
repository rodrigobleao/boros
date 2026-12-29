import { AGENT_GUIDE_PATH, DECISION_RECORDS_DIR } from "./constants.ts";
import { decisionRecordLengthFindings } from "./documents/docs-limits.ts";
import { isDocumentPath } from "./documents/release-names.ts";
import {
  isSkillText,
  isSourceOfACheck,
  ruleIdsReportedByChecks,
  skillTextFindings,
} from "./documents/skill-texts.ts";
import { isStepText, stepTextFindings } from "./documents/step-texts.ts";
import type { Finding } from "./finding.ts";
import { BIOME_CONFIGURATION_PATH } from "./names/function-size-list.ts";
import {
  FIXTURE_CONFIGURATION_PATH,
  LINT_RULES_README_PATH,
  lintRuleIdsOfRepository,
  lintRuleRegisteredFindings,
} from "./names/lint-rules-registered.ts";
import { type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";
import { pathMentionFindings, scriptMentionFindings, testMentionFindings } from "./shared/doc-paths.ts";
import { checkMatchedNothingFindings } from "./shared/matched-nothing.ts";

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

function skillLibraryFindings(repository: RepositoryFiles, biomeConfigurationJson: string): Finding[] {
  const textOfPath = (path: string) => ({ path, text: readTextOfRepositoryFile(repository, path) });
  return skillTextFindings({
    repositoryPaths: repository.paths,
    skillTexts: repository.paths.filter(isSkillText).map(textOfPath),
    ruleIds: new Set([
      ...ruleIdsReportedByChecks(repository.paths.filter(isSourceOfACheck).map(textOfPath)),
      ...lintRuleIdsOfRepository(repository.paths, biomeConfigurationJson),
    ]),
  });
}

export function documentFindings(repository: RepositoryFiles): Finding[] {
  const biomeConfigurationJson = readTextIfInRepository(repository, BIOME_CONFIGURATION_PATH) ?? "{}";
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
      biomeConfigurationJson,
      fixtureConfigurationJson: readTextIfInRepository(repository, FIXTURE_CONFIGURATION_PATH) ?? "{}",
      lintRulesReadme: readTextIfInRepository(repository, LINT_RULES_README_PATH) ?? "",
    }),
    ...skillLibraryFindings(repository, biomeConfigurationJson),
    ...stepTextFindings(
      repository.paths
        .filter(isStepText)
        .map((path) => ({ path, text: readTextOfRepositoryFile(repository, path) })),
    ),
  ];
}
