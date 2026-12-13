import type { Card } from "@boros/shared";
import { z } from "zod";
import type { Git } from "../git";
import { anyOverlap, parseScope } from "../scheduler/scope";

/**
 * The local merge queue and the integration branch (boros#695, ADR 0089). While GitHub cannot be reached, a card whose
 * run is finished waits here, in order, instead of pushing its branch and opening its pull request. The integration
 * branch is the default branch with the queued cards merged on top, so a card that depends on one of them (or writes
 * its files) starts from their work. Nothing here ever pushes, and nothing merges into the default branch: on return
 * the queued cards open their pull requests in this order and merge only through the hosted CI, as any card does.
 */

/** The local branch holding the default branch plus the queued cards. Never pushed. */
export const INTEGRATION_BRANCH = "boros/integration";

const Entry = z.object({
  project: z.string(),
  card: z.string(),
  /** The card's branch in the project's clone. */
  branch: z.string(),
  repo: z.string(),
  dependsOn: z.array(z.string()),
  writeScope: z.array(z.string()),
  queuedAt: z.string(),
  /** Its pull request is open: the cards behind it may open theirs. */
  opened: z.boolean().default(false),
  /** Dependencies added on GitHub while it waited (resync): its pull request waits until they are done. */
  waitFor: z.array(z.string()).default([]),
});
export type LocalQueueEntry = z.infer<typeof Entry>;

const QUEUE_KEY = "offline.mergeQueue";

interface Kv {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** Whether a dependency reference (`#12`, `repo#12`, an old id) names the card `id`. */
export function namesCard(ref: string, id: string): boolean {
  return ref === id || (ref.startsWith("#") && id.endsWith(ref));
}

/** The cards waiting to open their pull requests, in the order they finished, kept in the database. */
export class LocalMergeQueue {
  constructor(private readonly kv: Kv) {}

  /** The queued cards, oldest first; of one project when `project` is given. */
  list(project?: string): LocalQueueEntry[] {
    const raw = this.kv.get(QUEUE_KEY);
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Unreadable: nothing queued. The cards stay held and run again once GitHub answers.
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const all = parsed.flatMap((x) => {
      const r = Entry.safeParse(x);
      return r.success ? [r.data] : [];
    });
    return project === undefined ? all : all.filter((e) => e.project === project);
  }

  count(): number {
    return this.list().length;
  }

  isQueued(project: string, card: string): boolean {
    return this.list().some((e) => e.project === project && e.card === card);
  }

  /** Queue a finished card at the end; one queued already keeps its place. */
  enqueue(card: Card, branch: string, at: Date): void {
    if (this.isQueued(card.project, card.id)) return;
    const entry: LocalQueueEntry = {
      project: card.project,
      card: card.id,
      branch,
      repo: card.repo,
      dependsOn: card.dependsOn,
      writeScope: card.writeScope,
      queuedAt: at.toISOString(),
      opened: false,
      waitFor: [],
    };
    this.save([...this.list(), entry]);
  }

  /** The card's pull request is open: the cards behind it may open theirs. */
  opened(project: string, card: string): void {
    this.update(project, card, (e) => ({ ...e, opened: true }));
  }

  /** Make a queued card wait for these cards before its pull request (a dependency added on GitHub). */
  waitFor(project: string, card: string, deps: string[]): void {
    this.update(project, card, (e) => ({ ...e, waitFor: [...new Set([...e.waitFor, ...deps])] }));
  }

  /** Drop the dependencies `done` says are done from every card's wait. */
  settleWaits(done: (project: string, ref: string) => boolean): void {
    const all = this.list();
    const next = all.map((e) => ({ ...e, waitFor: e.waitFor.filter((d) => !done(e.project, d)) }));
    if (next.some((e, i) => e.waitFor.length !== all[i]?.waitFor.length)) this.save(next);
  }

  /**
   * Release the waits on dependencies that are over: done or cancelled in the project's cards (the card cache), so a
   * queued card that waited for a dependency added on GitHub opens its pull request once it is.
   */
  settleOnCards(cardsOf: (project: string) => Card[]): void {
    const over = new Set(["done", "cancelled"]);
    this.settleWaits((project, ref) =>
      cardsOf(project).some((c) => over.has(c.status) && namesCard(ref, c.id)),
    );
  }

  /** The card left the queue (merged, failed, stopped); null when it was not queued. */
  leave(project: string, card: string): LocalQueueEntry | null {
    const all = this.list();
    const gone = all.find((e) => e.project === project && e.card === card) ?? null;
    if (gone) this.save(all.filter((e) => e !== gone));
    return gone;
  }

  /**
   * Whether a queued card may open its pull request now: every card ahead of it in its project opened its own (or
   * left), and nothing it waits for is still open. A card not queued may always open.
   */
  turn(project: string, card: string): { open: true } | { open: false; why: string } {
    const queue = this.list(project);
    const at = queue.findIndex((e) => e.card === card);
    if (at < 0) return { open: true };
    const ahead = queue.slice(0, at).find((e) => !e.opened);
    if (ahead) return { open: false, why: `${ahead.card} opens its pull request first` };
    const waits = queue[at]?.waitFor ?? [];
    if (waits.length > 0) return { open: false, why: `it waits for ${waits.join(", ")}` };
    return { open: true };
  }

  /**
   * The queued cards a new card of the project starts on top of: the last one it depends on or whose write scope
   * overlaps its own, and every card queued before it (the integration branch keeps the queue's order). Empty when
   * the card needs none of them: it starts from the default branch.
   */
  under(card: Card): LocalQueueEntry[] {
    const queue = this.list(card.project).filter((e) => e.card !== card.id);
    const mine = card.writeScope.map((w) => parseScope(w, card.repo));
    let last = -1;
    queue.forEach((e, i) => {
      const depends = card.dependsOn.some((ref) => namesCard(ref, e.card));
      const overlaps = anyOverlap(
        mine,
        e.writeScope.map((w) => parseScope(w, e.repo)),
      );
      if (depends || overlaps) last = i;
    });
    return queue.slice(0, last + 1);
  }

  private update(project: string, card: string, change: (e: LocalQueueEntry) => LocalQueueEntry): void {
    this.save(this.list().map((e) => (e.project === project && e.card === card ? change(e) : e)));
  }

  private save(entries: LocalQueueEntry[]): void {
    this.kv.set(QUEUE_KEY, entries.length > 0 ? JSON.stringify(entries) : "");
  }
}

/** The integration branch as built: its commit, and the queued branches it holds and the ones that conflicted. */
export interface Integration {
  sha: string;
  included: string[];
  conflicted: string[];
}

/** git identity of the integration commits: they never leave the machine. */
const IDENTITY = ["-c", "user.name=boros", "-c", "user.email=boros@localhost"];

/**
 * Build the integration branch: `base` (the default branch) with each queued branch merged on top, in order, without
 * a worktree (`merge-tree --write-tree`). A branch that conflicts with the ones before it is left out (its own card
 * resolves that against the real default branch on return). The branch is only ever local: nothing is pushed.
 */
export async function buildIntegration(git: Git, base: string, branches: string[]): Promise<Integration> {
  let tip = await git.run("rev-parse", "--verify", `${base}^{commit}`);
  const included: string[] = [];
  const conflicted: string[] = [];
  for (const branch of branches) {
    const merged = await git.tryRun("merge-tree", "--write-tree", "--no-messages", tip, branch);
    const tree = merged.out.split("\n")[0]?.trim() ?? "";
    if (!merged.ok || !/^[0-9a-f]{40,64}$/.test(tree)) {
      conflicted.push(branch);
      continue;
    }
    tip = await git.run(
      ...IDENTITY,
      "commit-tree",
      tree,
      "-p",
      tip,
      "-p",
      branch,
      "-m",
      `integration: ${branch} (local only, never pushed)`,
    );
    included.push(branch);
  }
  await git.run("update-ref", `refs/heads/${INTEGRATION_BRANCH}`, tip);
  return { sha: tip, included, conflicted };
}
