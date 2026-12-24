import type { Finding } from "../finding.ts";

export function checkMatchedNothingFindings(
  rule: string,
  filesItReads: string,
  matchedPaths: readonly string[],
): Finding[] {
  if (matchedPaths.length > 0) return [];
  return [
    {
      rule: "boros/check-matched-nothing",
      where: filesItReads,
      problem: `The check ${rule} found no file to read, so it would pass having read nothing.`,
      fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
    },
  ];
}
