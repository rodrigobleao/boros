import { Card, type CardStatus, type Project } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { Git } from "../git";
import type { JudgeAsk, JudgeQuestion } from "../judge/judge";
import type { JudgeAnswer } from "../sessions/protocol";
import {
  describeChanges,
  type PathFate,
  refreshScope,
  type ScopeHistory,
  type ScopeRefresh,
} from "./scope-refresh";
import { type GitReads, GitScopeHistory, type HistoryRange } from "./scope-refresh-git";

/** What the refresh needs from the heart. */
export interface ScopeRefreshDeps {
  db: Db;
  /** Save the card (its issue and the heart's copy). */
  save: (project: Project, card: Card) => Promise<void>;
  comment: (project: Project, card: Card, body: string) => Promise<void>;
  /** Record the change in the undo log (ADR 0026), with the card as it was before. */
  audit: (project: Project, card: string, summary: string, before: Card) => void;
  setStatus: (project: Project, card: Card, status: CardStatus) => Promise<void>;
  /** The judge, when there is one: absent, an ambiguous refresh leaves the card as it was and tells the head. */
  judge?: (ask: JudgeAsk) => Promise<JudgeAnswer[]>;
  recordJudged?: (
    project: Project,
    card: Card,
    question: JudgeQuestion,
    answer: Extract<JudgeAnswer, { verdict: "decide" }>,
  ) => Promise<unknown>;
  note: (project: string, text: string) => void;
  warn: (message: string) => void;
  /** Tests replace how a repository's default branch is read. */
  history?: (repoPath: string, range: HistoryRange) => Promise<ScopeHistory>;
  /** The commit a repository's default branch is at, and its ref. */
  head?: (repoPath: string) => Promise<{ ref: string; sha: string }>;
}

/** The refresh a card last had: the default branch's commit, its scope then, and the paths the judge kept. */
const Refreshed = z.object({
  sha: z.string(),
  scope: z.array(z.string()),
  keep: z.array(z.string()).default([]),
});
type Refreshed = z.infer<typeof Refreshed>;

export const refreshedKey = (project: string, card: string): string => `scope-refresh:${project}/${card}`;

const KEEP = "Keep it as it is";
const DROP = "Drop it";
const KEEP_ALL = "Keep the card's previous write scope";
const BLOCK = "Block the card until the head or the user gives it a new write scope";

/**
 * What one refresh pass read from the default branches, shared by its cards (FIX-117): a history per repository and
 * range, the fate of each path in it, and every git read (a commit's files do not depend on the range).
 */
export interface RefreshPass {
  histories: Map<string, Promise<ScopeHistory>>;
  reads: Map<string, GitReads>;
}

export function newPass(): RefreshPass {
  return { histories: new Map(), reads: new Map() };
}

/** A history that reads each path's fate once. */
function readOnce(history: ScopeHistory): ScopeHistory {
  const fates = new Map<string, Promise<PathFate>>();
  return {
    assembled: (path) => history.assembled(path),
    fate: (path) => {
      let fate = fates.get(path);
      if (!fate) {
        fate = history.fate(path);
        fates.set(path, fate);
      }
      return fate;
    },
  };
}

/** The default branch of a checkout as the runner bases cards on it: origin's when there is a remote. */
async function defaultHead(repoPath: string): Promise<{ ref: string; sha: string }> {
  const git = new Git(repoPath);
  const branch = await git.defaultBranch();
  for (const ref of [`origin/${branch}`, branch]) {
    const r = await git.tryRun("rev-parse", "--verify", `${ref}^{commit}`);
    if (r.ok) return { ref, sha: r.out.split("\n")[0]?.trim() ?? "" };
  }
  throw new Error(`${repoPath} has no ${branch} branch`);
}

/**
 * Write scopes follow the code (FIX-107): before a card can start, its write scope is brought up to date with the
 * default branch, so a path a merge split, moved or deleted no longer makes cards overlap (or miss the code they
 * change). Each change is posted on the card and goes in the undo log. A deleted path whose successor is not clear,
 * or a card left with no path, is the judge's to decide; until it has, the card does not start.
 */
export class ScopeRefresher {
  private readonly asking = new Set<string>();
  private readonly running = new Map<string, Promise<Card>>();

  constructor(private readonly d: ScopeRefreshDeps) {}

  /** Whether the judge is deciding the card's write scope: it does not start meanwhile. */
  pending(project: string, card: string): boolean {
    return this.asking.has(`${project}/${card}`);
  }

  /** Refresh the cards of `statuses` among `cards`; resolves with the list, refreshed cards replaced. */
  async refreshAll(project: Project, cards: Card[], statuses: ReadonlySet<CardStatus>): Promise<Card[]> {
    const pass = newPass();
    const heads = new Map<string, Promise<{ ref: string; sha: string } | null>>();
    const out: Card[] = [];
    for (const card of cards) {
      if (!statuses.has(card.status) || this.pending(project.slug, card.id)) {
        out.push(card);
        continue;
      }
      const repo = project.repos.find((r) => r.name === card.repo);
      if (!repo) {
        out.push(card);
        continue;
      }
      let head = heads.get(repo.path);
      if (!head) {
        head = (this.d.head ?? defaultHead)(repo.path).catch((e: unknown) => {
          this.d.warn(
            `Cannot read the default branch of ${repo.path} to refresh write scopes: ${e instanceof Error ? e.message : String(e)}`,
          );
          return null;
        });
        heads.set(repo.path, head);
      }
      const at = await head;
      out.push(at ? await this.refresh(project, card, repo.path, at, pass) : card);
    }
    return out;
  }

  /** One card's refresh; two callers refreshing the same card share it. */
  async refresh(
    project: Project,
    card: Card,
    repoPath: string,
    at: { ref: string; sha: string },
    pass: RefreshPass = newPass(),
  ): Promise<Card> {
    const key = `${project.slug}/${card.id}`;
    const busy = this.running.get(key);
    if (busy) return busy;
    const run = this.refreshOnce(project, card, repoPath, at, pass).finally(() => this.running.delete(key));
    this.running.set(key, run);
    return run;
  }

  /** The pass's history of a repository over a range: opened once, each path's fate read once. */
  private history(pass: RefreshPass, repoPath: string, range: HistoryRange): Promise<ScopeHistory> {
    const key = JSON.stringify([repoPath, range.ref, range.sinceSha, range.sinceDate]);
    let history = pass.histories.get(key);
    if (!history) {
      let reads = pass.reads.get(repoPath);
      if (!reads) {
        reads = new Map();
        pass.reads.set(repoPath, reads);
      }
      const shared = reads;
      const open =
        this.d.history ?? ((path: string, r: HistoryRange) => GitScopeHistory.open(path, r, shared));
      history = open(repoPath, range).then(readOnce);
      pass.histories.set(key, history);
    }
    return history;
  }

  private last(project: string, card: string): Refreshed | null {
    const raw = this.d.db.kvGet(refreshedKey(project, card));
    if (!raw) return null;
    try {
      const parsed = Refreshed.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      // Unreadable: the card is refreshed again from its creation date, which only repeats the same changes.
      return null;
    }
  }

  private remember(project: string, card: string, value: Refreshed): void {
    this.d.db.kvSet(refreshedKey(project, card), JSON.stringify(value));
  }

  private async refreshOnce(
    project: Project,
    card: Card,
    repoPath: string,
    at: { ref: string; sha: string },
    pass: RefreshPass,
  ): Promise<Card> {
    const last = this.last(project.slug, card.id);
    const same = last !== null && JSON.stringify(last.scope) === JSON.stringify(card.writeScope);
    if (same && last.sha === at.sha) return card;
    // Only merges since the last refresh count while the scope is the one it left; an edited scope is read anew.
    const range: HistoryRange = {
      ref: at.ref,
      sinceSha: same ? last.sha : null,
      sinceDate: card.createdAt,
    };
    const keep = new Set(same ? last.keep : []);
    const history = await this.history(pass, repoPath, range);
    // A new migration the card adds is named after the card: two cards never claim the same one (FIX-134).
    const result = await refreshScope(card.writeScope, card.repo, history, keep, card.id.toLowerCase());
    const needsJudge = card.status !== "backlog" && (result.ambiguous.length > 0 || result.emptied);
    if (needsJudge) {
      this.ask(project, card, result, at.sha, [...keep]);
      return card;
    }
    // A backlog card is planned again when promoted: an unclear path is dropped rather than asked about.
    const scope =
      card.status === "backlog"
        ? result.scope.filter((p) => !result.ambiguous.some((a) => a.path === p))
        : result.scope;
    const lines = [
      ...describeChanges(result.changes),
      ...(card.status === "backlog"
        ? result.ambiguous.map(
            (a) =>
              `${a.path}: dropped, a merge deleted it and its successor is not clear (${a.candidates.join(", ")})`,
          )
        : []),
    ];
    const updated = await this.apply(project, card, scope, lines, "boros refreshed");
    this.remember(project.slug, card.id, { sha: at.sha, scope: updated.writeScope, keep: [...keep] });
    return updated;
  }

  /** Save a new write scope: posted on the card and recorded in the undo log. Unchanged, nothing happens. */
  private async apply(
    project: Project,
    card: Card,
    scope: string[],
    lines: string[],
    who: string,
  ): Promise<Card> {
    if (JSON.stringify(scope) === JSON.stringify(card.writeScope)) return card;
    const updated = Card.parse({ ...card, writeScope: scope });
    await this.d.save(project, updated);
    const list = lines.map((l) => `- ${l}`).join("\n");
    this.d.audit(
      project,
      card.id,
      `${who} ${card.id}'s write scope to follow the code: ${lines.join("; ")}`,
      card,
    );
    await this.post(
      project,
      updated,
      `### Write scope refreshed\n\n${who} this card's write scope to follow the default branch:\n\n${list}\n\nWrite scope now: ${scope.join(", ") || "none"}`,
    );
    this.d.note(project.slug, `${card.id}'s write scope was refreshed: ${lines.join("; ")}.`);
    return updated;
  }

  /** Post on the card's issue; a failure is logged, never thrown: the refresh itself is saved already. */
  private async post(project: Project, card: Card, body: string): Promise<void> {
    await this.d
      .comment(project, card, body)
      .catch((e: unknown) =>
        this.d.warn(
          `A write scope note could not be posted on ${card.id}'s issue: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /** The judge decides in the background; the card does not start until it has. */
  private ask(project: Project, card: Card, result: ScopeRefresh, sha: string, keep: string[]): void {
    const key = `${project.slug}/${card.id}`;
    this.asking.add(key);
    void this.decide(project, card, result, sha, keep)
      .catch((e: unknown) => {
        this.d.warn(
          `The judge's decision on ${card.id}'s write scope failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        // Not asked again until the default branch moves: the card keeps its scope, nothing is widened.
        this.remember(project.slug, card.id, { sha, scope: card.writeScope, keep });
      })
      .finally(() => this.asking.delete(key));
  }

  /** The questions for a refresh the heart may not apply by itself. */
  static questions(card: Card, result: ScopeRefresh): JudgeQuestion[] {
    const changes = describeChanges(result.changes);
    const facts = changes.length > 0 ? ["", "Already refreshed:", ...changes.map((c) => `- ${c}`)] : [];
    if (result.emptied)
      return [
        {
          id: "empty",
          text: [
            `Merges on the default branch deleted every path of ${card.id}'s write scope (${card.writeScope.join(", ")}): it would be left with none.`,
            ...facts,
            "",
            "Keep its previous write scope, or block it until the head or the user gives it a new one.",
          ].join("\n"),
          options: [KEEP_ALL, BLOCK],
          kind: "write-scope",
        },
      ];
    return result.ambiguous.map((a, i) => {
      const options = [
        ...a.candidates.map((c) => `Replace it with ${c}`),
        ...(a.candidates.length > 1 ? [`Replace it with all of: ${a.candidates.join(", ")}`] : []),
        DROP,
        KEEP,
      ];
      return {
        id: `p${i + 1}`,
        text: [
          `A merge on the default branch deleted ${a.path}, in ${card.id}'s write scope. Part of its content went to ${a.candidates.join(", ")}, none clearly: which of them should ${card.id} write instead? Nothing is added to the scope without your decision.`,
          ...facts,
        ].join("\n"),
        options,
        kind: "write-scope",
      };
    });
  }

  private async decide(
    project: Project,
    card: Card,
    result: ScopeRefresh,
    sha: string,
    keep: string[],
  ): Promise<void> {
    const questions = ScopeRefresher.questions(card, result);
    const answers = this.d.judge
      ? await this.d.judge({ project, card, risk: card.risk, questions })
      : questions.map((q): JudgeAnswer => ({ id: q.id, verdict: "user", why: "boros has no judge" }));
    let scope = [...result.scope];
    const kept = new Set(keep);
    const lines = describeChanges(result.changes);
    const left: string[] = [];
    for (const q of questions) {
      const a = answers.find((x) => x.id === q.id);
      const choice = a?.verdict === "decide" ? (q.options.find((o) => same(o, a.choice)) ?? null) : null;
      if (a?.verdict !== "decide" || choice === null) {
        const why = a === undefined || a.verdict === "decide" ? "no clear choice" : a.why || a.verdict;
        left.push(`${q.text.split("\n")[0]} (${why})`);
        continue;
      }
      await this.d
        .recordJudged?.(project, card, q, a)
        .catch((e: unknown) =>
          this.d.warn(
            `The judge's decision on ${card.id}'s write scope could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      if (q.id === "empty") {
        if (choice === BLOCK) {
          await this.d.setStatus(project, card, "blocked");
          await this.post(
            project,
            card,
            `### Blocked: no write scope left\n\nMerges deleted every path of this card's write scope. boros's judge blocked it until the head or the user gives it a new write scope.\n\n**The judge:** ${a.rationale}`,
          );
          this.d.note(project.slug, `${card.id} is blocked: merges deleted every path of its write scope.`);
          this.remember(project.slug, card.id, { sha, scope: card.writeScope, keep });
          return;
        }
        scope = [...card.writeScope];
        for (const p of card.writeScope) kept.add(p);
        lines.push(`every path kept as it was, decided by the judge: ${a.rationale}`);
        continue;
      }
      const path = result.ambiguous[Number(q.id.slice(1)) - 1]?.path;
      if (path === undefined) continue;
      const at = scope.indexOf(path);
      const rest = scope.filter((p) => p !== path);
      if (choice === KEEP) {
        kept.add(path);
        lines.push(`${path}: kept, decided by the judge`);
        continue;
      }
      const to =
        choice === DROP
          ? []
          : choice
              .replace(/^Replace it with (all of: )?/, "")
              .split(", ")
              .filter((p) => p !== "");
      scope = [
        ...rest.slice(0, Math.max(0, at)),
        ...to.filter((p) => !rest.includes(p)),
        ...rest.slice(Math.max(0, at)),
      ];
      lines.push(
        to.length > 0
          ? `${path}: replaced with ${to.join(", ")}, decided by the judge`
          : `${path}: dropped, decided by the judge`,
      );
    }
    // An unanswered question leaves its path as it was: nothing is widened without a decision.
    if (left.length > 0) {
      const body = left.map((l) => `- ${l}`).join("\n");
      await this.post(
        project,
        card,
        `### Write scope: left as it was\n\nThe judge did not decide:\n\n${body}`,
      );
      this.d.note(project.slug, `${card.id}'s write scope could not be refreshed: ${left.join("; ")}`);
    }
    const updated = await this.apply(project, card, scope, lines, "boros and its judge refreshed");
    this.remember(project.slug, card.id, { sha, scope: updated.writeScope, keep: [...kept] });
  }
}

function same(a: string, b: string): boolean {
  const norm = (t: string) =>
    t
      .trim()
      .toLowerCase()
      .replace(/[.\s]+$/, "");
  return norm(a) === norm(b);
}
