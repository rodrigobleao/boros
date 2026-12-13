import { isDeepStrictEqual } from "node:util";
import type { Card, CardStatus } from "@boros/shared";
import { z } from "zod";
import type { QueuedWrite } from "../reconcile/cached-backend";
import type { OutboxEntry, Resynced } from "./connectivity";

/**
 * The resync when GitHub answers again after boros worked without it (boros#695, ADR 0089). For every card the heart
 * touched meanwhile, GitHub's version is merged per field with the heart's, against the version the heart last read
 * (the base), before any queued write is applied:
 *
 * - a card closed, deleted or cancelled on GitHub wins: its run stops, its branch is kept, its queued writes are dropped;
 * - a status the user set on GitHub wins: the card stops at its next safe point, the heart's status writes are dropped;
 * - a field changed on one side only takes that side; one changed on both sides keeps GitHub's value, and a changed
 *   write scope or acceptance criterion sends the card back to its fang with the new text;
 * - a dependency added on GitHub makes a queued card wait for it before its pull request;
 * - a pull request closed or a branch deleted on GitHub wins: the card stops with that reason.
 *
 * Writes already applied are skipped by their idempotency key (Connectivity).
 */

/** Statuses that mean the card is over on GitHub's side. */
const CLOSED: ReadonlySet<CardStatus> = new Set(["done", "cancelled"]);

/** Fields that are no edit of the card's content: never merged here. */
const NOT_MERGED = new Set(["status", "issue", "startQueue", "doneAt"]);

/** What the resync makes of one card. */
export type CardResync =
  | { kind: "gone"; why: string }
  | { kind: "status"; status: CardStatus; why: string }
  | {
      kind: "merged";
      /** The card with GitHub's and the heart's changes merged per field. */
      card: Card;
      /** Fields both sides changed: GitHub's value was kept. */
      conflicts: string[];
      /** The new write scope or acceptance criteria the fang must follow, when GitHub changed them. */
      refang: string | null;
      /** Dependencies added on GitHub. */
      newDependencies: string[];
    };

/**
 * Merge one card. `base` is the version the heart last read from GitHub (null when it never did: the heart's own copy
 * is the base then, so GitHub's changes win field by field), `ours` the heart's copy, `theirs` GitHub's (null: deleted).
 * `statusBase` is the status GitHub held before the heart's first queued status write: a GitHub status still equal to
 * it is the heart's write not applied yet, never a status the user set.
 */
export function resyncCard(
  base: Card | null,
  ours: Card,
  theirs: Card | null,
  statusBase: CardStatus | null = null,
): CardResync {
  if (!theirs) return { kind: "gone", why: `${ours.id} was deleted on GitHub` };
  const from = base ?? ours;
  const fromStatus = statusBase ?? from.status;
  if (CLOSED.has(theirs.status) && theirs.status !== ours.status)
    return {
      kind: "gone",
      why: `${ours.id} was ${theirs.status === "done" ? "closed" : "cancelled"} on GitHub`,
    };
  if (theirs.status !== fromStatus && theirs.status !== ours.status)
    return {
      kind: "status",
      status: theirs.status,
      why: `${ours.id} was moved to ${theirs.status} on GitHub`,
    };
  const [b, o, t] = [from, ours, theirs] as Record<string, unknown>[];
  const merged: Record<string, unknown> = { ...o };
  const conflicts: string[] = [];
  const theirsChanged = new Set<string>();
  for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    if (NOT_MERGED.has(key)) continue;
    const [was, mine, now] = [b?.[key], o?.[key], t?.[key]];
    if (isDeepStrictEqual(mine, now) || isDeepStrictEqual(now, was)) continue;
    theirsChanged.add(key);
    if (!isDeepStrictEqual(mine, was)) conflicts.push(key);
    if (now === undefined) delete merged[key];
    else merged[key] = now;
  }
  const card = merged as Card;
  const refang = [
    theirsChanged.has("writeScope")
      ? `Write scope now:\n${card.writeScope.map((w) => `- ${w}`).join("\n")}`
      : "",
    theirsChanged.has("acceptance")
      ? `Acceptance criteria now:\n${card.acceptance.map((a, i) => `${i + 1}. ${a}`).join("\n")}`
      : "",
  ]
    .filter((x) => x !== "")
    .join("\n\n");
  const newDependencies = theirs.dependsOn.filter((d) => !from.dependsOn.includes(d));
  return { kind: "merged", card, conflicts, refang: refang === "" ? null : refang, newDependencies };
}

/** What the resync needs from the heart. */
export interface ResyncPorts {
  /** The cards the heart touched while it worked without GitHub, besides those with queued writes. */
  touched(): Array<{ project: string; card: string }>;
  /** The version of the card the heart last read from GitHub; null when unknown. */
  base(project: string, card: string): Card | null;
  /** The heart's copy of the card; null when it has none. */
  ours(project: string, card: string): Card | null;
  /** GitHub's cards of a project, as listed now. */
  theirs(project: string): Promise<Card[]>;
  /** Why the card's pull request or branch is gone on GitHub (closed, deleted); null when it is not. */
  pullRequestGone(project: string, card: Card): Promise<string | null>;
  /** Stop the card now (closed on GitHub): its branch is kept. */
  stop(project: string, card: string, why: string): void;
  /** Stop the card at its next safe point (the user changed its status). */
  stopAtSafePoint(project: string, card: string, why: string): void;
  /** Send the card back to its fang with the text that changed. */
  refang(project: string, card: string, text: string): void;
  /** Make a queued card wait for these cards before its pull request. */
  waitFor(project: string, card: string, deps: string[]): void;
}

/**
 * Resync the queued writes with GitHub: each touched card is merged by the rules above and its consequences applied;
 * the writes are kept, rewritten onto GitHub's version, or dropped. Returns the writes to apply, in their order, and
 * one line for each dropped or conflicted card.
 */
export async function resyncWrites(
  entries: OutboxEntry<QueuedWrite>[],
  ports: ResyncPorts,
): Promise<Resynced<QueuedWrite>> {
  const touched = new Map<string, { project: string; card: string }>();
  for (const e of entries)
    touched.set(`${e.write.project}/${e.write.card.id}`, {
      project: e.write.project,
      card: e.write.card.id,
    });
  for (const t of ports.touched()) touched.set(`${t.project}/${t.card}`, t);
  const lists = new Map<string, Card[]>();
  const verdicts = new Map<string, CardResync>();
  const report: string[] = [];
  for (const [key, { project, card }] of touched) {
    if (!lists.has(project)) lists.set(project, await ports.theirs(project));
    const ours =
      ports.ours(project, card) ??
      entries.find((e) => `${e.write.project}/${e.write.card.id}` === key)?.write.card;
    if (!ours) continue;
    const theirs = lists.get(project)?.find((c) => c.id === card) ?? null;
    // The status GitHub held before the heart's first queued status write (the write records the card as it was).
    const firstStatus = entries.find(
      (e) => `${e.write.project}/${e.write.card.id}` === key && e.write.kind === "setStatus",
    );
    let verdict = resyncCard(ports.base(project, card), ours, theirs, firstStatus?.write.card.status ?? null);
    if (verdict.kind === "merged") {
      const gone = await ports.pullRequestGone(project, ours);
      if (gone) verdict = { kind: "gone", why: `${card}: ${gone}` };
    }
    verdicts.set(key, verdict);
    const dropped = (kinds: QueuedWrite["kind"][]) =>
      entries.filter((e) => `${e.write.project}/${e.write.card.id}` === key && kinds.includes(e.write.kind))
        .length;
    if (verdict.kind === "gone") {
      ports.stop(project, card, verdict.why);
      const n = dropped(["setStatus", "updateCard", "comment"]);
      report.push(`${verdict.why}: stopped, branch kept${n > 0 ? `, ${n} queued write(s) dropped` : ""}`);
    } else if (verdict.kind === "status") {
      ports.stopAtSafePoint(project, card, verdict.why);
      const n = dropped(["setStatus"]);
      report.push(
        `${verdict.why}: stops at its next safe point${n > 0 ? `, ${n} status write(s) dropped` : ""}`,
      );
    } else {
      if (verdict.conflicts.length > 0)
        report.push(`${card} changed on both sides (${verdict.conflicts.join(", ")}): GitHub's value kept`);
      if (verdict.refang) ports.refang(project, card, verdict.refang);
      if (verdict.newDependencies.length > 0) {
        ports.waitFor(project, card, verdict.newDependencies);
        report.push(`${card} waits for ${verdict.newDependencies.join(", ")} before its pull request`);
      }
    }
  }
  const kept = entries.flatMap((e): OutboxEntry<QueuedWrite>[] => {
    const key = `${e.write.project}/${e.write.card.id}`;
    const verdict = verdicts.get(key);
    const theirs = lists.get(e.write.project)?.find((c) => c.id === e.write.card.id);
    if (!verdict) return [e];
    if (verdict.kind === "gone") return [];
    if (verdict.kind === "status") return e.write.kind === "setStatus" ? [] : [e];
    // The merged card is written over GitHub's: nothing GitHub changed is put back.
    if (e.write.kind === "updateCard")
      return [{ key: e.key, write: { ...e.write, card: verdict.card, ...(theirs ? { base: theirs } : {}) } }];
    return [e];
  });
  return { entries: kept, report };
}

/** The part of a saved pull request record (pipeline/runner/support.ts SavedPullRequest) the resync reads. */
const SavedNumber = z.object({ number: z.number().int().positive() });

/** The number of a card's pull request from its saved record (`pr:<project>/<card>`); null when there is none. */
export function savedPullRequestNumber(raw: string | null): number | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Not a saved pull request: no number to look up.
    return null;
  }
  const saved = SavedNumber.safeParse(parsed);
  return saved.success ? saved.data.number : null;
}
