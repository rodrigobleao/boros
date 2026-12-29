import type { Finding } from "../finding.ts";
import { lineOfPosition } from "../shared/source-tokens.ts";

/**
 * Version 1.0, written 1.0, 1.0.0 or v1, and not as a part of another number such as 0.1.0, 11.0 or
 * v1.5. Only the owner declares it, by hand, so no document is named after it before.
 */
const NAME_OF_THE_RELEASE_THE_OWNER_DECLARES = /(?<![\d.])1\.0(?!\d)|(?<![a-z\d.])v1(?![a-z\d]|\.\d)/i;

const DOCUMENT_ENDING = ".md";
const TITLE = /^# .*$/m;

const FIX =
  "Name it after what it holds, or after a version that exists, such as 0.6.0-alpha.1. The owner names 1.0 when they declare it.";

export function isDocumentPath(path: string): boolean {
  return path.endsWith(DOCUMENT_ENDING);
}

export function releaseNameInPathFindings(path: string): Finding[] {
  if (!NAME_OF_THE_RELEASE_THE_OWNER_DECLARES.test(path)) return [];
  return [
    {
      rule: "boros/release-name",
      where: path,
      problem: "The path of the document is named after version 1.0, which only the owner declares, by hand.",
      fix: FIX,
    },
  ];
}

export function releaseNameInTitleFindings(document: Readonly<{ path: string; text: string }>): Finding[] {
  const title = TITLE.exec(document.text);
  if (title === null || !NAME_OF_THE_RELEASE_THE_OWNER_DECLARES.test(title[0])) return [];
  return [
    {
      rule: "boros/release-name",
      where: `${document.path}:${lineOfPosition(document.text, title.index)}`,
      problem:
        "The title of the document is named after version 1.0, which only the owner declares, by hand.",
      fix: FIX,
    },
  ];
}
