import { z } from "zod";
import type { Db } from "../db/database";
import type { PullRequestReview } from "../github/github";
import {
  type ChewVerdict,
  type Finding,
  FindingClass,
  FindingDispute,
  findingText,
  type ReviewFinding,
  type Verification,
} from "../sessions/protocol";
import {
  classLabel,
  type DeferredFinding,
  isEssential,
  normalisedClaim,
  sameAnchor,
} from "./review-findings";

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

/** A finding as the fang and the verifier read it: one line, then its evidence and its siblings. */
export function findingWithEvidence(f: ReviewFinding): string {
  const line = f.evidence
    ? `${findingText(f)}\n   Evidence: ${f.evidence.replace(/\n/g, "\n   ")}`
    : findingText(f);
  return `${line}${siblingsLine("Siblings (same error elsewhere)", f.siblings)}`;
}

/** A finding's siblings (boros#1522) on a line of their own, after a label; nothing when it has none. */
function siblingsLine(label: string, siblings: string[] | undefined): string {
  return siblings?.length ? `\n   ${label}: ${siblings.join("; ")}` : "";
}

/** The rank of a severity when two reviewers report the same finding: the heavier one wins. */
const WEIGHT: Record<ReviewFinding["severity"], number> = { blocking: 2, pre_existing: 1, nit: 0 };

/** Where a finding is, as a sibling of another one names it: `file:line`, or null without a file. */
function placeOf(f: ReviewFinding): string | null {
  return f.file ? `${f.file}${f.line !== undefined ? `:${f.line}` : ""}` : null;
}

/**
 * Two reviewers' findings are the same when they make the same claim. Sharing a line or a class is not enough: two
 * different claims about one line are two findings, and merging them would drop one before the fang sees it.
 */
function sameFinding(a: ReviewFinding, b: ReviewFinding): boolean {
  return normalisedClaim(a.summary) === normalisedClaim(b.summary);
}

/**
 * One finding out of two reviewers' reports of it: the heavier one's text, the other's evidence, rule and class
 * when it lacks them, and both sets of siblings. The same claim made at another place is a sibling too.
 */
function mergedFinding(a: ReviewFinding, b: ReviewFinding): ReviewFinding {
  const [main, other] = WEIGHT[b.severity] > WEIGHT[a.severity] ? [b, a] : [a, b];
  const here = placeOf(main);
  const there = placeOf(other);
  const siblings = [
    ...new Set([
      ...(main.siblings ?? []),
      ...(other.siblings ?? []),
      ...(there && there !== here ? [there] : []),
    ]),
  ];
  const evidence = main.evidence ?? other.evidence;
  const rule = main.rule ?? other.rule;
  const kind = main.class ?? other.class;
  return {
    ...main,
    ...(kind !== undefined ? { class: kind } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
    ...(rule !== undefined ? { rule } : {}),
    ...(siblings.length > 0 ? { siblings } : {}),
  };
}

/**
 * The two verdicts of a dual first review (boros#1522) as one: it asks for changes when either does, and its findings
 * are both reviewers', deduplicated: a finding of the second reviewer that makes the same claim as one of the first's
 * (`sameFinding`) joins it, at most one per finding. Each reviewer's own findings are kept as it wrote them, as a single
 * review keeps them. An approving reviewer's findings stay nits (as `triage` reads them), so the other reviewer's
 * verdict never turns them into blocking ones.
 */
export function mergeVerdicts(a: ChewVerdict, b: ChewVerdict): ChewVerdict {
  const asJudged = (v: ChewVerdict): ReviewFinding[] =>
    v.verdict === "approve"
      ? v.findings.map((f) => (f.severity === "blocking" ? { ...f, severity: "nit" as const } : f))
      : v.findings;
  const findings: ReviewFinding[] = [...asJudged(a)];
  const firsts = findings.length;
  const joined = new Set<number>();
  for (const f of asJudged(b)) {
    const i = findings.findIndex((g, at) => at < firsts && !joined.has(at) && sameFinding(g, f));
    const found = findings[i];
    if (found === undefined) findings.push(f);
    else {
      findings[i] = mergedFinding(found, f);
      joined.add(i);
    }
  }
  const previous = [...(a.previous ?? []), ...(b.previous ?? [])];
  return {
    verdict: a.verdict === "changes" || b.verdict === "changes" ? "changes" : "approve",
    findings,
    previous: previous.length > 0 ? previous : undefined,
  };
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

/**
 * Where a tracked finding stands (HEART-103): `open` was sent to the fang and not yet seen fixed, `resolved` a later
 * review found fixed, `disputed` the fang or the verifier disagrees with the reviewer, `deferred` a later round found
 * it new and not essential and filed it elsewhere (boros#1279; `why` says where). A deferred finding is stored as
 * `resolved` (it no longer concerns this pull request), so the card story and older releases read it unchanged.
 */
export type FindingState = "open" | "resolved" | "disputed" | "deferred";

/** A blocking finding followed across the review rounds of one pull request. */
export interface TrackedFinding {
  id: number;
  state: FindingState;
  summary: string;
  file?: string;
  line?: string;
  rule?: string;
  evidence?: string;
  /** Why it is disputed, or where a deferred one was filed. */
  why?: string;
  /** Its class, as the last round that raised it gave it. */
  class?: FindingClass;
  /** The quoted lines that were in its committed file when it was raised: what the anchor check looks for. */
  anchor?: string[];
  /** The other places or variants with the same error (boros#1522). */
  siblings?: string[];
  openedRound: number;
  updatedRound: number;
}

export interface LedgerKey {
  project: string;
  card: string;
  pr: number;
}

interface FindingRow {
  id: number;
  state: Exclude<FindingState, "deferred">;
  file: string | null;
  line: string | null;
  summary: string;
  rule: string | null;
  evidence: string | null;
  why: string | null;
  opened_round: number;
  updated_round: number;
}

/**
 * What the review_findings table has no column for (boros#1279): the class, whether a `resolved` row was deferred, and
 * the anchor. Kept in the kv table, so no migration and no older release is affected; read leniently, since a row the
 * heart wrote is all it holds.
 */
const Extras = z
  .object({
    class: FindingClass.optional().catch(undefined),
    deferred: z.boolean().optional().catch(undefined),
    anchor: z.array(z.string()).optional().catch(undefined),
    siblings: z.array(z.string()).optional().catch(undefined),
  })
  .catch({});
type Extras = z.infer<typeof Extras>;

const extrasKey = (key: LedgerKey, id: number) => `review-finding:${key.project}/${key.card}/${key.pr}/${id}`;

/** A finding's extras as stored; an unreadable value reads as none (it only held hints). */
function readExtras(raw: string | null): Extras {
  if (raw === null) return {};
  try {
    return Extras.parse(JSON.parse(raw));
  } catch {
    // Not JSON: the kv row was not written by the ledger, so it carries nothing the ledger needs.
    return {};
  }
}

/** The findings of each pull request's review, kept across rounds, runs and restarts. */
export class ReviewLedger {
  constructor(private readonly db: Db) {}

  list(key: LedgerKey): TrackedFinding[] {
    return this.db
      .all<FindingRow>(
        "SELECT * FROM review_findings WHERE project = ? AND card = ? AND pr = ? ORDER BY id",
        key.project,
        key.card,
        key.pr,
      )
      .map((r): TrackedFinding => {
        const extras = readExtras(this.db.kvGet(extrasKey(key, r.id)));
        return {
          id: r.id,
          state: r.state === "resolved" && extras.deferred ? "deferred" : r.state,
          summary: r.summary,
          ...(extras.class !== undefined ? { class: extras.class } : {}),
          ...(extras.anchor?.length ? { anchor: extras.anchor } : {}),
          ...(extras.siblings?.length ? { siblings: extras.siblings } : {}),
          ...(r.file !== null ? { file: r.file } : {}),
          ...(r.line !== null ? { line: r.line } : {}),
          ...(r.rule !== null ? { rule: r.rule } : {}),
          ...(r.evidence !== null ? { evidence: r.evidence } : {}),
          ...(r.why !== null ? { why: r.why } : {}),
          openedRound: r.opened_round,
          updatedRound: r.updated_round,
        };
      });
  }

  save(key: LedgerKey, findings: TrackedFinding[]): void {
    for (const f of findings) {
      const extras: Extras = {
        ...(f.class !== undefined ? { class: f.class } : {}),
        ...(f.state === "deferred" ? { deferred: true } : {}),
        ...(f.anchor?.length ? { anchor: f.anchor } : {}),
        ...(f.siblings?.length ? { siblings: f.siblings } : {}),
      };
      this.db.kvSet(extrasKey(key, f.id), JSON.stringify(extras));
      this.db.run(
        `INSERT INTO review_findings
           (project, card, pr, id, state, file, line, summary, rule, evidence, why, opened_round, updated_round)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project, card, pr, id) DO UPDATE SET state = excluded.state, file = excluded.file,
           line = excluded.line, summary = excluded.summary, rule = excluded.rule, evidence = excluded.evidence,
           why = excluded.why, updated_round = excluded.updated_round`,
        key.project,
        key.card,
        key.pr,
        f.id,
        f.state === "deferred" ? "resolved" : f.state,
        f.file ?? null,
        f.line ?? null,
        f.summary,
        f.rule ?? null,
        f.evidence ?? null,
        f.why ?? null,
        f.openedRound,
        f.updatedRound,
      );
    }
  }

  /** Record the fang's disputes of open findings; unreadable ones and other numbers are ignored. */
  dispute(key: LedgerKey, disputes: unknown[]): TrackedFinding[] {
    const open = this.list(key).filter((f) => f.state === "open");
    const disputed = disputes.flatMap((d) => {
      const read = FindingDispute.safeParse(d);
      const found = read.success ? open.find((f) => f.id === read.data.finding) : undefined;
      return read.success && found ? [{ ...found, state: "disputed" as const, why: read.data.why }] : [];
    });
    this.save(key, disputed);
    return disputed;
  }

  /** The commit the pull request's last review round read (boros#1522); null before its first. */
  lastHead(key: LedgerKey): string | null {
    return this.db.kvGet(headKey(key));
  }

  /** Remember the commit a review round read: the next round tells what the fix changed since. */
  setHead(key: LedgerKey, commit: string): void {
    this.db.kvSet(headKey(key), commit);
  }
}

const headKey = (key: LedgerKey) => `review-head:${key.project}/${key.card}/${key.pr}`;

/**
 * The earlier finding `f` is about: the one it names, else the one with its file and summary, else the one with its
 * file and anchor (a reworded finding keeps its identity, boros#1279).
 */
function earlierOf(f: ReviewFinding, earlier: TrackedFinding[]): TrackedFinding | undefined {
  return (
    earlier.find((e) => e.id === f.previous) ??
    earlier.find((e) => e.file === f.file && normalisedClaim(e.summary) === normalisedClaim(f.summary)) ??
    earlier.find((e) => sameAnchor(e, f))
  );
}

function asRaised(e: TrackedFinding): ReviewFinding {
  const { file, line, rule, evidence } = e;
  return {
    severity: "blocking",
    summary: e.summary,
    ...(e.class !== undefined ? { class: e.class } : {}),
    ...(e.siblings?.length ? { siblings: e.siblings } : {}),
    ...(file !== undefined ? { file } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(rule !== undefined ? { rule } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
    previous: e.id,
  };
}

/**
 * Read a verdict against the earlier rounds: what it raises (a finding about an earlier one carries its number) and
 * the resolved findings it repeats without saying the code regressed, which are never raised again. A deferred
 * finding repeated is not raised again either, unless the reviewer now finds it essential. An open or disputed finding
 * the reviewer only lists as still open is raised too.
 */
export function recheck(
  verdict: ChewVerdict,
  earlier: TrackedFinding[],
): { raised: ReviewFinding[]; repeated: ReviewFinding[] } {
  const raised: ReviewFinding[] = [];
  const repeated: ReviewFinding[] = [];
  for (const finding of verdict.findings) {
    const { previous: _, ...f } = finding;
    const old = earlierOf(finding, earlier);
    if (!old) raised.push(f);
    else if (old.state === "deferred") {
      if (f.severity === "blocking" && isEssential(f)) raised.push({ ...f, previous: old.id });
      else repeated.push({ ...f, previous: old.id });
    } else if (old.state !== "resolved") raised.push({ ...asRaised(old), ...f, previous: old.id });
    // A regression brings its own evidence: what was seen before it was fixed proves nothing now.
    else if (f.regressed) raised.push({ ...f, previous: old.id });
    else repeated.push({ ...f, previous: old.id });
  }
  if (verdict.verdict === "changes")
    for (const old of earlier) {
      if (old.state === "resolved" || old.state === "deferred") continue;
      if (raised.some((f) => f.previous === old.id)) continue;
      if (verdict.previous?.some((p) => p.finding === old.id && p.state === "open"))
        raised.push(asRaised(old));
    }
  return { raised, repeated };
}

/**
 * The ledger after a round. A confirmed finding is open; one the verifier rejected is disputed (a rejected regression
 * stays resolved); a deferred one is deferred, with where it was filed. Of the others, one the reviewer calls
 * resolved is resolved, and so is one whose anchor code is gone (`anchorsGone`, boros#1279) and every open one of a
 * round that sends nothing back. `sent` numbers the confirmed findings, in their order.
 */
export function settle(
  earlier: TrackedFinding[],
  round: number,
  review: {
    verdict: ChewVerdict;
    confirmed: ReviewFinding[];
    rejected: Array<{ finding: ReviewFinding; why: string }>;
    deferred?: DeferredFinding[];
    /** Earlier findings whose quoted code is gone from their file. */
    anchorsGone?: number[];
  },
): {
  changed: TrackedFinding[];
  sent: TrackedFinding[];
  resolved: TrackedFinding[];
  deferred: TrackedFinding[];
} {
  const changed = new Map<number, TrackedFinding>();
  let last = Math.max(0, ...earlier.map((e) => e.id));
  const track = (f: ReviewFinding, state: FindingState, why?: string): TrackedFinding => {
    const old = earlier.find((e) => e.id === f.previous && !changed.has(e.id));
    const { summary, file, line, rule, evidence } = f;
    const kind = f.class ?? old?.class;
    const siblings = f.siblings ?? old?.siblings;
    const next: TrackedFinding = {
      id: old?.id ?? ++last,
      state,
      summary,
      ...(kind !== undefined ? { class: kind } : {}),
      ...(siblings?.length ? { siblings } : {}),
      ...(old?.anchor && old.file === file ? { anchor: old.anchor } : {}),
      ...(file !== undefined ? { file } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(rule !== undefined ? { rule } : {}),
      ...(evidence !== undefined ? { evidence } : {}),
      ...(why !== undefined ? { why } : {}),
      openedRound: old?.openedRound ?? round,
      updatedRound: round,
    };
    changed.set(next.id, next);
    return next;
  };
  const sent = review.confirmed.map((f) => track(f, "open"));
  for (const { finding, why } of review.rejected) {
    if (earlier.some((e) => e.id === finding.previous && e.state === "resolved")) continue;
    track(finding, "disputed", `the verifier did not confirm it: ${why}`);
  }
  const deferred = (review.deferred ?? []).map(({ finding, filed }) => track(finding, "deferred", filed));
  const resolved: TrackedFinding[] = [];
  for (const old of earlier) {
    if (old.state === "resolved" || old.state === "deferred" || changed.has(old.id)) continue;
    const said =
      review.verdict.previous?.some((p) => p.finding === old.id && p.state === "resolved") ||
      review.anchorsGone?.includes(old.id);
    if (!said && !(sent.length === 0 && old.state === "open")) continue;
    const { why: _, ...rest } = old;
    const next: TrackedFinding = { ...rest, state: "resolved", updatedRound: round };
    changed.set(next.id, next);
    resolved.push(next);
  }
  return { changed: [...changed.values()], sent, resolved, deferred };
}

/** A tracked finding in one line, with its number after it. */
export function trackedText(f: TrackedFinding): string {
  return `${findingText({ ...f, severity: "blocking" })} [F${f.id}]`;
}

/** A line followed by its evidence, indented. */
function withEvidence(line: string, evidence: string | undefined): string {
  return evidence ? `${line}\n   Evidence: ${evidence.replace(/\n/g, "\n   ")}` : line;
}

/** A finding as the fang is sent it: its line, numbered, then its evidence and its siblings. */
export function sentText(f: TrackedFinding): string {
  return `${withEvidence(trackedText(f), f.evidence)}${siblingsLine("Siblings (same error elsewhere)", f.siblings)}`;
}

/** What the fang is told of a finding's siblings (boros#1522): the whole class is the fix. */
export const FIX_THE_CLASS = "Siblings (fix the whole class, with a test that covers the set)";

/** A finding as the fang is told to fix it: its line, numbered, with its class, then its evidence and siblings. */
export function fixText(f: TrackedFinding): string {
  return `${withEvidence(`${trackedText(f)} (${classLabel(f)})`, f.evidence)}${siblingsLine(FIX_THE_CLASS, f.siblings)}`;
}

/** What the next reviewer is told of the earlier rounds; empty on the first. */
export function earlierSection(earlier: TrackedFinding[]): string {
  if (earlier.length === 0) return "";
  const lines = earlier.map(
    (f) =>
      `- F${f.id} (${f.state}) ${findingText({ ...f, severity: "blocking" })}${f.why ? (f.state === "deferred" ? ` — ${f.why}` : ` — disputed because: ${f.why}`) : ""}${f.siblings?.length ? `\n  Siblings: ${f.siblings.join("; ")}` : ""}`,
  );
  return [
    "## Findings of earlier review rounds",
    "",
    ...lines,
    "",
    "Check every open and disputed one against the code and give its state in the verdict's `previous`. A finding with siblings is fixed only when its whole class is: check every sibling, look for other places with the same error, and check that a test covers the set. Raise a resolved one again only if the code regressed. A deferred one is tracked elsewhere: never raise it again unless it is a correctness, security or acceptance problem.",
  ].join("\n");
}

/** The lines of the new side of a diff that a review comment can be anchored to, by file. */
export function anchorableLines(diff: string): Map<string, Set<number>> {
  const files = new Map<string, Set<number>>();
  let lines: Set<number> | null = null;
  let at = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const text of diff.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      if (text.startsWith("\\")) continue;
      if (!text.startsWith("+")) oldLeft--;
      if (!text.startsWith("-")) {
        newLeft--;
        lines?.add(at++);
      }
      continue;
    }
    if (text.startsWith("+++ ")) {
      lines = null;
      if (text.startsWith("+++ b/")) {
        lines = new Set();
        files.set(text.slice("+++ b/".length).replace(/\t$/, ""), lines);
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (!hunk) continue;
    oldLeft = Number(hunk[1] ?? 1);
    at = Number(hunk[2]);
    newLeft = Number(hunk[3] ?? 1);
  }
  return files;
}

/** The most of a review's body GitHub takes. */
const MAX_BODY = 60_000;

/**
 * The one review a round posts on the pull request: what goes to the fang, what is resolved, and the notes that do not
 * block, with a comment on every line of the change a finding or a nit names. Null when there is nothing to say.
 */
export function batchedReview(round: {
  round: number;
  diff: string;
  sent: TrackedFinding[];
  resolved: TrackedFinding[];
  repeated: ReviewFinding[];
  /** New findings this round deferred instead of blocking on (boros#1279), with where they were filed. */
  deferred?: TrackedFinding[];
  nits: ReviewFinding[];
  /** The notes of reviewComment. */
  notes: string | null;
  /** Who reviewed, when two reviewers did (a dual first review, boros#1522). */
  reviewers?: string;
}): PullRequestReview | null {
  const anchors = anchorableLines(round.diff);
  const comments: PullRequestReview["comments"] = [];
  /** Anchor a comment to the finding's line; false when the change does not show that line. */
  const anchor = (file: string | undefined, line: string | undefined, body: string): boolean => {
    const at = Number.parseInt(line ?? "", 10);
    if (!file || !anchors.get(file)?.has(at)) return false;
    comments.push({ path: file, line: at, body });
    return true;
  };
  const sections: string[] = [];
  const section = (title: string, items: string[]) => {
    if (items.length > 0) sections.push(`#### ${title}\n\n${items.map((i) => `- ${i}`).join("\n")}`);
  };
  if (round.reviewers) sections.push(`#### Reviewers\n\n${round.reviewers}`);
  section(
    "To fix (blocking)",
    round.sent.map((f) => {
      const line = `[${classLabel(f)}] ${trackedText(f)}`;
      const siblings = siblingsLine("Siblings", f.siblings);
      return anchor(f.file, f.line, sentText(f))
        ? `${line}${siblings}`
        : `${withEvidence(line, f.evidence)}${siblings}`;
    }),
  );
  section("Resolved since the last round", round.resolved.map(trackedText));
  section(
    "Deferred: new and not essential, so they do not block this card",
    (round.deferred ?? []).map((f) => `[${classLabel(f)}] ${trackedText(f)} — ${f.why ?? "not filed"}`),
  );
  section(
    "Not raised again: already resolved or deferred",
    round.repeated.map((f) => `${findingText(f)} [F${f.previous}]`),
  );
  for (const nit of round.nits) anchor(nit.file, nit.line, `Nit: ${findingWithEvidence(nit)}`);
  if (round.notes) sections.push(round.notes);
  if (sections.length === 0) return null;
  const body = [`### Review round ${round.round}`, ...sections].join("\n\n");
  return { body: body.slice(0, MAX_BODY), comments };
}

/**
 * Where a finding a review round opened was found (boros#1522): on the pull request's first review (`first`), or later
 * in code no fix touched since the earlier review (`unchanged`: the first review could have found it), or in code a fix
 * changed (`fixed`). `unknown` when the earlier review's commit or the fix's diff could not be read.
 */
export const OPENED_CODES = ["first", "unchanged", "fixed", "unknown"] as const;
export type OpenedCode = (typeof OPENED_CODES)[number];

const Opened = z.object({
  project: z.string(),
  at: z.string(),
  round: z.number(),
  code: z.enum(OPENED_CODES),
});
type Opened = z.infer<typeof Opened>;

const OPENED_PREFIX = "review-opened:";
const openedKey = (key: LedgerKey, id: number) =>
  `${OPENED_PREFIX}${key.project}/${key.card}/${key.pr}/${id}`;

/** Lines of a fix the reviewer may name a little off: a finding this close to a changed line is in changed code. */
const NEAR_LINES = 3;

/** The lines each file of a diff added or changed, on its new side: what a fix touched. */
export function touchedLines(diff: string): Map<string, Set<number>> {
  const files = new Map<string, Set<number>>();
  let lines: Set<number> | null = null;
  let at = 0;
  // File headers (`--- a/…`, `+++ b/…`) come only before a file's first hunk: inside one, a line starting `++ ` or
  // `-- ` is content.
  let inHunk = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff ")) inHunk = false;
    if (!inHunk && text.startsWith("+++ ")) {
      lines = text.startsWith("+++ b/") ? new Set() : null;
      if (lines) files.set(text.slice("+++ b/".length).replace(/\t$/, ""), lines);
      continue;
    }
    if (!inHunk && text.startsWith("--- ")) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      inHunk = true;
      at = Number(hunk[1]);
      continue;
    }
    if (!lines) continue;
    if (text.startsWith("+")) lines.add(at++);
    else if (text.startsWith("-")) {
      // A removed line changed the code around where it was.
      lines.add(at);
    } else if (!text.startsWith("\\")) at++;
  }
  return files;
}

/**
 * Whether a finding opened after the first review sits in code the fix changed (`touched`, from `touchedLines` of the
 * diff between the earlier review's commit and this one) or in code no fix touched; `unknown` without that diff or a
 * file. A finding without a line is in changed code when its file changed.
 */
export function openedCode(
  f: Pick<TrackedFinding, "file" | "line">,
  touched: Map<string, Set<number>> | null,
): OpenedCode {
  if (!touched || !f.file) return "unknown";
  const lines = touched.get(f.file);
  if (!lines || lines.size === 0) return "unchanged";
  const at = Number.parseInt(f.line ?? "", 10);
  if (!Number.isFinite(at)) return "fixed";
  for (const line of lines) if (Math.abs(line - at) <= NEAR_LINES) return "fixed";
  return "unchanged";
}

/** Record the findings a review round opened, each with where it was found (boros#1522), for the metrics. */
export function recordOpened(
  db: Pick<Db, "kvSet">,
  key: LedgerKey,
  round: number,
  at: Date,
  opened: Array<{ id: number; code: OpenedCode }>,
): void {
  for (const { id, code } of opened) {
    const value: Opened = { project: key.project, at: at.toISOString(), round, code };
    db.kvSet(openedKey(key, id), JSON.stringify(value));
  }
}

/**
 * How many findings the review rounds opened in a period, and how many of them after the first review (boros#1522):
 * in code unchanged since an earlier review (the first review missed them) or in code a fix changed. Shares are of
 * every finding opened; null when none was.
 */
export interface LateFindings {
  opened: number;
  late: number;
  unchanged: number;
  fixed: number;
  unknown: number;
  lateShare: number | null;
  unchangedShare: number | null;
  fixedShare: number | null;
}

/** The late findings of a period, of one project or of all. */
export function lateFindings(db: Pick<Db, "all">, since: Date, until: Date, project?: string): LateFindings {
  const prefix = project === undefined ? OPENED_PREFIX : `${OPENED_PREFIX}${project}/`;
  const rows = db.all<{ value: string }>(
    "SELECT value FROM kv WHERE substr(key, 1, ?) = ?",
    prefix.length,
    prefix,
  );
  const counts: Record<OpenedCode, number> = { first: 0, unchanged: 0, fixed: 0, unknown: 0 };
  const from = since.getTime();
  const to = until.getTime();
  for (const row of rows) {
    let read: ReturnType<typeof Opened.safeParse>;
    try {
      read = Opened.safeParse(JSON.parse(row.value));
    } catch {
      // Not JSON: not a record this module wrote, so it counts as no finding.
      continue;
    }
    if (!read.success) continue;
    const at = Date.parse(read.data.at);
    if (at < from || at > to) continue;
    counts[read.data.code] += 1;
  }
  const opened = counts.first + counts.unchanged + counts.fixed + counts.unknown;
  const late = opened - counts.first;
  const share = (n: number) => (opened > 0 ? n / opened : null);
  return {
    opened,
    late,
    unchanged: counts.unchanged,
    fixed: counts.fixed,
    unknown: counts.unknown,
    lateShare: share(late),
    unchangedShare: share(counts.unchanged),
    fixedShare: share(counts.fixed),
  };
}
