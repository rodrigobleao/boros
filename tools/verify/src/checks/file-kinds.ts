export const FOLDER_OF_LINT_RULES = "lint-rules/";

export const FOLDER_OF_PATTERN_RULES = ".github/semgrep/";

const TEST_FILE_ENDING = ".test.ts";
const FOLDER_OF_CONTRACT_SUITES = "/testing/";

export function canFileDeclareTests(path: string): boolean {
  return path.endsWith(TEST_FILE_ENDING) || path.includes(FOLDER_OF_CONTRACT_SUITES);
}
