import type { SweepOutcome } from "../sessions/protocol";
import type { SweepItem } from "./ledger";

/** A commit of a sweep card's branch. */
export interface Commit {
  sha: string;
  subject: string;
}

/** How a commit names the sweep item it fixes (HEART-125): `sweep #12` anywhere in its subject. */
export function itemRef(id: number): string {
  return `sweep #${id}`;
}

/** The ids of the sweep items a commit subject names. */
export function namedItems(subject: string): number[] {
  return [...subject.matchAll(/\bsweep #(\d+)\b/gi)].map((m) => Number(m[1]));
}

/** The commit that names an item, the oldest one when several do. */
export function commitOf(id: number, commits: Commit[]): Commit | undefined {
  return [...commits].reverse().find((c) => namedItems(c.subject).includes(id));
}

/** What a sweep card's report means for one of its items. */
export type ItemResult =
  | { item: SweepItem; result: "fixed"; commit: Commit }
  | { item: SweepItem; result: "obsolete" | "promoted" | "failed"; reason: string };

/**
 * Settle a sweep card's report (HEART-125). `done` stands only with a commit naming the item; an item the report leaves
 * out is fixed when a commit names it and failed otherwise. `commits` are the branch's, newest first.
 */
export function settle(items: SweepItem[], outcomes: SweepOutcome[], commits: Commit[]): ItemResult[] {
  return items.map((item): ItemResult => {
    const reported = outcomes.find((o) => o.item === item.id);
    const commit = commitOf(item.id, commits);
    const failed = (reason: string): ItemResult => ({ item, result: "failed", reason });
    if (!reported)
      return commit ? { item, result: "fixed", commit } : failed("the sweep's report left it out");
    if (reported.outcome === "done")
      return commit
        ? { item, result: "fixed", commit }
        : failed(`reported done, but no commit names \`${itemRef(item.id)}\``);
    if (reported.outcome === "failed") return failed(reported.reason || "the sweep's fang could not fix it");
    return { item, result: reported.outcome, reason: reported.reason ?? "" };
  });
}

/** A sweep item as one line: its id, title and file. */
export function itemLine(item: SweepItem): string {
  return `#${item.id} ${item.title} (\`${item.path}\`)`;
}

/** The pull request's checklist (HEART-125): every item of the sweep card and what became of it. */
export function checklist(items: SweepItem[], commits: Commit[]): string {
  const lines = items.map((item) => {
    const commit = commitOf(item.id, commits);
    if ((item.status === "fixed" || item.status === "done") && commit)
      return `- [x] ${itemLine(item)}: ${commit.sha.slice(0, 12)} ${commit.subject}`;
    if (item.status === "obsolete") return `- [ ] ${itemLine(item)}: obsolete, ${item.outcomeReason ?? ""}`;
    if (item.status === "promoted") return `- [ ] ${itemLine(item)}: promoted, ${item.outcomeReason ?? ""}`;
    return `- [ ] ${itemLine(item)}: not fixed, back in the sweep ledger (${item.outcomeReason ?? "no reason"})`;
  });
  return ["### Sweep checklist", "", ...lines].join("\n");
}
