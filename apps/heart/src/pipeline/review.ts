import { type Finding, findingText, type ReviewFinding, type Verification } from "../sessions/protocol";

/**
 * What the heart makes of a reviewer's findings (ADR 0048). Only blocking findings that cite evidence or a rule may
 * send a card back to its fang, and only once the verifier confirms them; everything else is posted on the pull
 * request or filed as a follow-up card, and never starts a round.
 */
export interface Triage {
  /** Blocking findings with evidence or a rule: they go to the verifier. */
  blocking: ReviewFinding[];
  /** Blocking findings with neither: never sent to the fang. */
  unsupported: ReviewFinding[];
  nits: ReviewFinding[];
  preExisting: ReviewFinding[];
}

/** A blocking finding counts only when it shows the code it saw or names the rule it breaks. */
export function hasEvidence(f: ReviewFinding): boolean {
  return Boolean(f.evidence?.trim() || f.rule?.trim());
}

/** Sort a verdict's findings. An approving verdict never sends the card back: its findings are read as nits. */
export function triage(verdict: "approve" | "changes", findings: ReviewFinding[]): Triage {
  const t: Triage = { blocking: [], unsupported: [], nits: [], preExisting: [] };
  for (const f of findings) {
    if (f.severity === "pre_existing") t.preExisting.push(f);
    else if (f.severity === "nit" || verdict === "approve") t.nits.push(f);
    else if (hasEvidence(f)) t.blocking.push(f);
    else t.unsupported.push(f);
  }
  return t;
}

/** A finding as the fang and the verifier read it: one line, then its evidence. */
export function findingWithEvidence(f: ReviewFinding): string {
  return f.evidence
    ? `${findingText(f)}\n   Evidence: ${f.evidence.replace(/\n/g, "\n   ")}`
    : findingText(f);
}

/** The numbered findings the verifier checks. */
export function verifierList(findings: ReviewFinding[]): string {
  return findings.map((f, i) => `${i + 1}. ${findingWithEvidence(f)}`).join("\n");
}

/**
 * The blocking findings the verifier confirmed. Without an answer (the session failed or its answer could not be
 * read) every finding that passed the evidence filter goes on: the review never stalls on the verifier.
 */
export function confirmed(
  findings: ReviewFinding[],
  verification: Verification | null,
): { confirmed: ReviewFinding[]; rejected: Array<{ finding: ReviewFinding; why: string }> } {
  if (!verification) return { confirmed: findings, rejected: [] };
  const kept: ReviewFinding[] = [];
  const rejected: Array<{ finding: ReviewFinding; why: string }> = [];
  findings.forEach((finding, i) => {
    const answer = verification.findings.find((a) => a.finding === i + 1);
    if (answer?.confirmed) kept.push(finding);
    else rejected.push({ finding, why: answer?.why || "the verifier did not confirm it" });
  });
  return { confirmed: kept, rejected };
}

/** Pre-existing findings that name a file become follow-up cards; the others are only posted. */
export function followUpsOf(findings: ReviewFinding[]): { filed: Finding[]; unfiled: ReviewFinding[] } {
  const filed: Finding[] = [];
  const unfiled: ReviewFinding[] = [];
  for (const f of findings) {
    if (!f.file) {
      unfiled.push(f);
      continue;
    }
    const detail = [
      `Found by the review of another card${f.line !== undefined ? ` at line ${f.line}` : ""}: ${f.summary}`,
      f.rule ? `Rule: ${f.rule}` : "",
      f.evidence ? `Evidence: ${f.evidence}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    filed.push({ title: f.summary.slice(0, 120), path: f.file, detail: detail.slice(0, 2_000) });
  }
  return { filed, unfiled };
}

/**
 * The one comment the review leaves on the pull request: its nits, and every finding that did not go to the fang
 * with the reason, so the user can audit what the heart set aside. Null when there is nothing to say.
 */
export function reviewComment(parts: {
  nits: ReviewFinding[];
  unsupported: ReviewFinding[];
  rejected: Array<{ finding: ReviewFinding; why: string }>;
  unfiled: ReviewFinding[];
}): string | null {
  const sections: string[] = [];
  const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
  if (parts.nits.length > 0) sections.push(`#### Nits\n\n${list(parts.nits.map(findingWithEvidence))}`);
  if (parts.unsupported.length > 0)
    sections.push(
      `#### Set aside: no evidence and no rule cited\n\n${list(parts.unsupported.map(findingText))}`,
    );
  if (parts.rejected.length > 0)
    sections.push(
      `#### Set aside: not confirmed by the verifier\n\n${list(parts.rejected.map((r) => `${findingText(r.finding)} — ${r.why}`))}`,
    );
  if (parts.unfiled.length > 0)
    sections.push(
      `#### Pre-existing, no file named (no follow-up card)\n\n${list(parts.unfiled.map(findingWithEvidence))}`,
    );
  if (sections.length === 0) return null;
  return `### Review notes (they do not block this card)\n\n${sections.join("\n\n")}`;
}
