/** One broken rule. `fix` says what to do about it, so the reader does not have to look the rule up. */
export type Finding = Readonly<{
  rule: string;
  where: string;
  problem: string;
  fix: string;
}>;

export function describeFinding(finding: Finding): string {
  return `${finding.where}  ${finding.rule}\n  ${finding.problem}\n  fix: ${finding.fix}`;
}
