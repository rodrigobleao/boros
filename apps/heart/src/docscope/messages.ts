/** What the issue, the fang and the reviewer are told about a card's docs (BRAIN-6). */
import type { DocReference, DocReferences } from "./references";

export interface DocPlan extends DocReferences {
  /** Docs the card may write: already in its scope, or added to it. */
  inScope: DocReference[];
  /** Docs that mention the change but are not in the scope: protected, or past the scope cap. */
  outside: DocReference[];
}

const line = (d: DocReference): string => `- ${d.path} (mentions ${d.identifiers.join(", ")})`;

/** The issue comment of a widening. */
export function widenedComment(added: string[], identifiers: string[]): string[] {
  return [
    "### scope widened for docs",
    "",
    `Added: ${added.join(", ")}`,
    "",
    identifiers.length > 0
      ? `They describe what this card changes (they mention ${identifiers.join(", ")}), so they are updated in the same pull request.`
      : "A new ADR that supersedes an accepted one the change touches.",
  ];
}

function frozen(plan: DocPlan, then: string): string[] {
  if (plan.frozenAdrs.length === 0) return [];
  return [
    "",
    `Accepted ADRs that mention them. They are never edited. ${then}`,
    ...plan.frozenAdrs.map(line),
  ];
}

/** The fang's brief: the docs it must keep true. */
export function fangDocs(plan: DocPlan): string {
  if (plan.inScope.length + plan.outside.length + plan.frozenAdrs.length === 0) return "";
  return [
    "## Docs this card must keep true",
    "A card that changes behaviour updates the docs that describe it, in the same pull request. These are in your write",
    "scope: update whatever your change makes untrue. Never report that as a finding.",
    ...plan.inScope.map(line),
    ...(plan.outside.length > 0
      ? ["", 'Not in your scope; ask for them with "scope" if your change makes them untrue:']
      : []),
    ...plan.outside.map(line),
    ...frozen(
      plan,
      "When your change contradicts one, write a new ADR in its folder that supersedes it and links to it.",
    ),
  ].join("\n");
}

/** The reviewer's brief: the docs to check against the change. */
export function chewDocs(plan: DocPlan): string {
  if (plan.inScope.length + plan.outside.length + plan.frozenAdrs.length === 0) return "";
  return [
    "## Docs that mention what this change touches",
    "Read each one against the diff. One that still describes the old behaviour is a blocking finding on this card, with",
    "the stale line as evidence: it is fixed in this pull request, never left to a follow-up card.",
    ...[...plan.inScope, ...plan.outside].map(line),
    ...frozen(
      plan,
      "A change that contradicts one without a new ADR superseding it, or that edits one, is a blocking finding.",
    ),
  ].join("\n");
}

/** What the fang hears when it reports drift in a doc of its own change. */
export function fixHereMessage(findings: Array<{ path: string; title: string; detail: string }>): string {
  return [
    "boros files no follow-up card for this: fix it here: the file is in your scope.",
    ...findings.map((f) => `- ${f.path}: ${f.title}. ${f.detail}`),
    "Fix it now, then finish with the boros-report block.",
  ].join("\n");
}
