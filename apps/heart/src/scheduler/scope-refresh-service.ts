import { Card, type CardStatus, type Project } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { Git } from "../git";
import type { JudgeAsk, JudgeQuestion } from "../judge/judge";
import type { JudgeAnswer } from "../sessions/protocol";
import { parseScope } from "./scope";
import { firstLines, ruleNarrowing } from "./scope-narrow-rule";
import {
  cardText,
  contestedFolders,
  describeChanges,
  describeNarrowings,
  type Family,
  isGlob,
  namedMembers,
  narrowScope,
  type PathFate,
  refreshScope,
  type ScopeHistory,
  type ScopeRefresh,
} from "./scope-refresh";
import { type GitReads, GitScopeHistory, type HistoryRange } from "./scope-refresh-git";

/** What the refresh needs from the heart. */
export interface ScopeRefreshDeps {
  db: Db;
  /**
   * The card as the heart knows it now, or null when it does not know it (FIX-131). A refresh reads git for a while:
   * the card it was given may be stale by then, and its status must never be written back.
   */
  current?: (project: string, card: string) => Card | null;
  /** Save the card (its issue and the heart's copy). */
  save: (project: Project, card: Card) => Promise<void>;
  comment: (project: Project, card: Card, body: string) => Promise<void>;
  /** Record the change in the undo log (ADR 0026), with the card as it was before. */
  audit: (project: Project, card: string, summary: string, before: Card) => void;
  setStatus: (project: Project, card: Card, status: CardStatus) => Promise<void>;
  /** The judge, when there is one: absent, an ambiguous refresh leaves the card as it was and tells the head. */
  judge?: (ask: JudgeAsk) => Promise<JudgeAnswer[]>;
  /**
   * The cheap route that narrows a folder write scope (FIX-234): the `narrow` role, answering from the files' first
   * lines. Absent, the judge narrows.
   */
  narrow?: (ask: JudgeAsk) => Promise<JudgeAnswer[]>;
  /** How many narrowings a model runs at once (scheduler.scopeNarrowings); default 2. */
  narrowLimit?: () => number;
  /** The first lines of a family member, quoted to the narrowing; default: read from the checkout. */
  firstLines?: (repoPath: string, member: string) => string | null;
  /** A narrowing ended (decided or not): the card may start, and the next one may be asked. */
  settled?: (project: string) => void;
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
  /**
   * The tracked files of a repository's checkout (HEART-160), null when they cannot be listed: a Ready card's folder
   * globs other cards also write are narrowed to them. Absent, no folder is narrowed for that reason.
   */
  files?: (repoPath: string) => readonly string[] | null;
}

/** The refresh a card last had: the default branch's commit, its scope then, and the paths the judge kept. */
const Refreshed = z.object({
  sha: z.string(),
  scope: z.array(z.string()),
  keep: z.array(z.string()).default([]),
});
type Refreshed = z.infer<typeof Refreshed>;

export const refreshedKey = (project: string, card: string): string => `scope-refresh:${project}/${card}`;
/** A card whose write scope was checked once for every successor of a split file (HEART-114). */
export const narrowedKey = (project: string, card: string): string => `scope-narrowed:${project}/${card}`;
/** The `<dir>/**` families a card keeps provisionally, for the judge to narrow when it starts (HEART-114). */
export const familiesKey = (project: string, card: string): string => `scope-families:${project}/${card}`;
/** The folder globs of a card already narrowed, or asked about, because other cards write in them (HEART-160). */
export const contestedKey = (project: string, card: string): string => `scope-contested:${project}/${card}`;

const Families = z.array(
  z.object({ glob: z.string(), members: z.array(z.string()), why: z.string().optional() }),
);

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

/** Done and cancelled cards are closed: nothing ever rewrites them (FIX-131). */
function closed(status: CardStatus): boolean {
  return status === "done" || status === "cancelled";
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
/** How a refresh may narrow a folder: `ask` false never opens a model session, it only narrows by text or rule. */
export interface RefreshOptions {
  ask?: boolean;
}

export class ScopeRefresher {
  private readonly asking = new Set<string>();
  private readonly running = new Map<string, Promise<Card>>();
  /** Narrowing sessions running now, and the narrowings waiting for one to end (FIX-234). */
  private narrowing = 0;
  private readonly queued: Array<() => void> = [];
  /**
   * Cards the scheduler picked while every narrowing slot and the queue behind them were taken (FIX-234): held out of
   * planning, like a pending card, until a narrowing ends; then the scheduler picks again among them.
   */
  private readonly deferred = new Set<string>();

  constructor(private readonly d: ScopeRefreshDeps) {}

  /** Whether the judge is deciding the card's write scope: it does not start meanwhile. */
  pending(project: string, card: string): boolean {
    const key = `${project}/${card}`;
    return this.asking.has(key) || this.deferred.has(key);
  }

  /**
   * Refresh the cards of `statuses` among `cards`; resolves with the list, refreshed cards replaced. `writers` are the
   * project's Ready and running cards: a Ready card's folder glob that one of them also writes is narrowed (HEART-160).
   */
  async refreshAll(
    project: Project,
    cards: Card[],
    statuses: ReadonlySet<CardStatus>,
    writers?: readonly Card[],
    options: RefreshOptions = {},
  ): Promise<Card[]> {
    const pass = newPass();
    const heads = new Map<string, Promise<{ ref: string; sha: string } | null>>();
    const out: Card[] = [];
    for (const card of cards) {
      if (closed(card.status) || !statuses.has(card.status) || this.pending(project.slug, card.id)) {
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
      out.push(at ? await this.refresh(project, card, repo.path, at, pass, writers, options) : card);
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
    writers?: readonly Card[],
    options: RefreshOptions = {},
  ): Promise<Card> {
    const key = `${project.slug}/${card.id}`;
    const busy = this.running.get(key);
    if (busy) return busy;
    const run = this.refreshOnce(project, card, repoPath, at, pass, writers, options).finally(() =>
      this.running.delete(key),
    );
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
    writers: readonly Card[] | undefined,
    options: RefreshOptions,
  ): Promise<Card> {
    if (closed(card.status)) return card;
    const narrowed = await this.narrowOnce(project, card, repoPath, at, pass);
    const refreshed = await this.refreshSince(project, narrowed, repoPath, at, pass);
    return this.narrowContested(project, refreshed, repoPath, writers, options);
  }

  /**
   * Scope hygiene (HEART-160): a Ready card's folder glob (`dir/**`) over a folder other Ready or running cards
   * (`writers`) write is narrowed to the files the card needs, through the same path as a split's folder
   * (narrowAtStart): to the files its text names, or else by the judge, in the background. The card does not start,
   * and so reserves nothing, until the judge has decided (pending). Each folder glob is narrowed once: a folder the
   * judge keeps is never asked about again. With `ask` false (the tick's pass over the whole Ready list, FIX-234) the
   * folders are only recorded and narrowed by text or rule: a model is asked when the card is about to start.
   */
  private async narrowContested(
    project: Project,
    card: Card,
    repoPath: string,
    writers: readonly Card[] | undefined,
    options: RefreshOptions,
  ): Promise<Card> {
    if (!writers || card.status !== "ready" || this.pending(project.slug, card.id)) return card;
    const files = this.d.files?.(repoPath);
    if (!files) return card;
    const asked = this.contested(project.slug, card.id);
    const families = contestedFolders(card, writers, files, (entry) => asked.includes(entry));
    if (families.length === 0) return card;
    this.d.db.kvSet(
      contestedKey(project.slug, card.id),
      JSON.stringify([...asked, ...families.map((f) => f.glob)]),
    );
    this.recordFamilies(project.slug, card, families);
    return this.narrowAtStart(project, card, options);
  }

  /** The folder globs of a card already narrowed or asked about because other cards write in them. */
  private contested(project: string, card: string): string[] {
    const raw = this.d.db.kvGet(contestedKey(project, card));
    if (!raw) return [];
    try {
      const parsed = z.array(z.string()).safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : [];
    } catch {
      // Unreadable: the folders are looked at again, which at worst asks the judge once more.
      return [];
    }
  }

  private async refreshSince(
    project: Project,
    card: Card,
    repoPath: string,
    at: { ref: string; sha: string },
    pass: RefreshPass,
  ): Promise<Card> {
    if (closed(card.status)) return card;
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
    const refreshed =
      card.status === "backlog"
        ? result.scope.filter((p) => !result.ambiguous.some((a) => a.path === p))
        : result.scope;
    // A split's folder is narrowed at once to the successors the card names (HEART-114).
    const narrowing = narrowScope(refreshed, cardText(card), result.families);
    const scope = narrowing.scope;
    const lines = [
      ...describeChanges(result.changes),
      ...describeNarrowings(narrowing.narrowings),
      ...(card.status === "backlog"
        ? result.ambiguous.map(
            (a) =>
              `${a.path}: dropped, a merge deleted it and its successor is not clear (${a.candidates.join(", ")})`,
          )
        : []),
    ];
    const updated = await this.apply(project, card, scope, lines, "boros refreshed");
    // A card closed or edited meanwhile is left as it is now; nothing is remembered, so an edited scope is read anew.
    if (!updated) return this.d.current?.(project.slug, card.id) ?? card;
    this.remember(project.slug, card.id, { sha: at.sha, scope: updated.writeScope, keep: [...keep] });
    this.recordFamilies(project.slug, updated, result.families);
    return updated;
  }

  /**
   * Once per card (HEART-114): a write scope an earlier refresh expanded with every successor of a split file is
   * narrowed to the successors the card's text names, plus its other paths; one that names none keeps the folder as
   * `<dir>/**`, provisionally, and the judge narrows it when the card starts (narrowAtStart). Read over the whole
   * history since the card was planned. A failure leaves the card as it is and is tried again at the next refresh.
   */
  private async narrowOnce(
    project: Project,
    card: Card,
    repoPath: string,
    at: { ref: string; sha: string },
    pass: RefreshPass,
  ): Promise<Card> {
    const key = narrowedKey(project.slug, card.id);
    if (this.d.db.kvGet(key) !== null) return card;
    if (!mayHoldFamily(card)) {
      this.d.db.kvSet(key, at.sha);
      return card;
    }
    const history = await this.history(pass, repoPath, {
      ref: at.ref,
      sinceSha: null,
      sinceDate: card.createdAt,
    });
    const split = await refreshScope(card.writeScope, card.repo, history, new Set(), card.id.toLowerCase());
    const narrowing = narrowScope(card.writeScope, cardText(card), split.families);
    const updated = await this.apply(
      project,
      card,
      narrowing.scope,
      describeNarrowings(narrowing.narrowings),
      "boros narrowed",
    );
    // Closed or edited meanwhile: left as it is now, and narrowed again at the next refresh.
    if (!updated) return this.d.current?.(project.slug, card.id) ?? card;
    this.recordFamilies(project.slug, updated, split.families);
    this.d.db.kvSet(key, at.sha);
    return updated;
  }

  /** Keep the families whose `<dir>/**` the card's scope still holds, for the judge when it starts. */
  private recordFamilies(project: string, card: Card, found: Family[]): void {
    const all = [...this.families(project, card.id)];
    for (const f of found) if (!all.some((x) => x.glob === f.glob)) all.push(f);
    const kept = all.filter((f) => card.writeScope.includes(f.glob));
    if (kept.length > 0) this.d.db.kvSet(familiesKey(project, card.id), JSON.stringify(kept));
    else this.d.db.run("DELETE FROM kv WHERE key = ?", familiesKey(project, card.id));
  }

  /** The provisional families recorded for a card. */
  families(project: string, card: string): Family[] {
    const raw = this.d.db.kvGet(familiesKey(project, card));
    if (!raw) return [];
    try {
      const parsed = Families.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : [];
    } catch {
      // Unreadable: nothing is narrowed at start, the card keeps its folder globs.
      return [];
    }
  }

  /**
   * A card about to start that keeps a split's folder provisionally (HEART-114): narrowed to the successors its text
   * names now, or to the one member its text points at by rule (FIX-234), or else by a model, in the background; the
   * card does not start until it has decided (pending). At most `narrowLimit` models narrow at once: the others wait
   * their turn, still pending. The reason is posted on the card, recorded as its decision and in the undo log.
   * With `ask` false no model is asked: the folder stays recorded for when the card starts. Resolves with the card.
   */
  async narrowAtStart(project: Project, card: Card, options: RefreshOptions = {}): Promise<Card> {
    const families = this.families(project.slug, card.id).filter((f) => card.writeScope.includes(f.glob));
    if (families.length === 0) return card;
    const text = narrowScope(card.writeScope, cardText(card), families);
    const named = text.narrowings.filter((n) => n.kind === "narrowed");
    let scope = text.scope;
    const lines = describeNarrowings(named);
    for (const f of families) {
      if (named.some((n) => n.glob === f.glob)) continue;
      const rule = ruleNarrowing(card, f);
      if (!rule) continue;
      scope = replaceEntry(scope, f.glob, [rule.member]);
      lines.push(`${f.glob}: narrowed by rule to ${rule.member}: ${rule.why}`);
    }
    if (lines.length > 0) {
      const updated = await this.apply(project, card, scope, lines, "boros narrowed");
      if (!updated) return this.d.current?.(project.slug, card.id) ?? card;
      this.rememberNarrowed(project.slug, card, updated);
      this.recordFamilies(project.slug, updated, []);
      if (lines.length === families.length) return updated;
      return this.narrowAtStart(project, updated, options);
    }
    if (options.ask === false) return card;
    const key = `${project.slug}/${card.id}`;
    if (this.asking.has(key) || this.deferred.has(key)) return card;
    if (this.full()) {
      this.deferred.add(key);
      return card;
    }
    this.asking.add(key);
    void this.inTurn(() => this.judgeFamilies(project, card, families))
      .catch((e: unknown) =>
        this.d.warn(
          `The judge's narrowing of ${card.id}'s write scope failed: ${e instanceof Error ? e.message : String(e)}`,
        ),
      )
      // Asked once: whatever the judge said, the card starts with the scope it then has.
      .finally(() => {
        this.d.db.run("DELETE FROM kv WHERE key = ?", familiesKey(project.slug, card.id));
        this.asking.delete(key);
        // A slot is free: the cards held meanwhile go back to the scheduler, which picks the next ones.
        this.deferred.clear();
        this.d.settled?.(project.slug);
      });
    return card;
  }

  /** How many narrowings run now, wait for a slot, and were held back for want of one (FIX-234). */
  narrowings(): { running: number; waiting: number; held: number } {
    return { running: this.narrowing, waiting: this.queued.length, held: this.deferred.size };
  }

  /**
   * Whether a narrowing asked now would wait behind a full queue: `narrowLimit` run and as many wait. Without a model
   * to ask, never.
   */
  private full(): boolean {
    if (!this.d.narrow && !this.d.judge) return false;
    return this.narrowing + this.queued.length >= 2 * this.limit();
  }

  private limit(): number {
    return Math.max(1, this.d.narrowLimit?.() ?? 2);
  }

  /**
   * Run a narrowing when one of the `narrowLimit` slots is free (FIX-234), in the order asked. Without a model to ask,
   * nothing is opened: it runs at once.
   */
  private async inTurn(work: () => Promise<void>): Promise<void> {
    if (!this.d.narrow && !this.d.judge) return work();
    if (this.narrowing >= this.limit()) await new Promise<void>((resolve) => this.queued.push(resolve));
    this.narrowing++;
    try {
      await work();
    } finally {
      this.narrowing--;
      this.queued.shift()?.();
    }
  }

  /** The judge's question for each provisional family of a card. */
  static familyQuestions(
    card: Card,
    families: Family[],
    lines: (member: string) => string | null = () => null,
  ): JudgeQuestion[] {
    return families.map((f, i) => ({
      id: `f${i + 1}`,
      text: [
        f.why
          ? `${card.id}'s write scope holds ${f.glob}, a whole folder of ${f.members.length} files: ${f.why}. The card's text names none of them.`
          : `${card.id}'s write scope holds ${f.glob}: a merge split a file into these ${f.members.length} files, and the card's text names none of them.`,
        `Which of them does ${card.id} write? Answer "${NARROW}: <path>, <path>" with the paths it needs (only paths of the list below), or "${keepGlob(f.glob)}" when it needs the whole folder.`,
        "",
        ...f.members.map((m) => `- ${m}`),
      ].join("\n"),
      context: excerpts(f.members, lines),
      options: [...f.members.map((m) => `${NARROW}: ${m}`), keepGlob(f.glob)],
      kind: "write-scope",
    }));
  }

  private async judgeFamilies(project: Project, card: Card, families: Family[]): Promise<void> {
    const repoPath = project.repos.find((r) => r.name === card.repo)?.path;
    const read = this.d.firstLines ?? firstLines;
    const questions = ScopeRefresher.familyQuestions(card, families, (m) =>
      repoPath ? read(repoPath, m) : null,
    );
    // The cheap narrowing route (FIX-234), or the judge where boros has none.
    const ask = this.d.narrow ?? this.d.judge;
    const answers = ask
      ? await ask({ project, card, risk: card.risk, questions })
      : questions.map((q): JudgeAnswer => ({ id: q.id, verdict: "user", why: "boros has no judge" }));
    let scope = [...card.writeScope];
    const lines: string[] = [];
    const left: string[] = [];
    for (const [i, q] of questions.entries()) {
      const family = families[i];
      if (!family) continue;
      const a = answers.find((x) => x.id === q.id);
      const to = a?.verdict === "decide" ? narrowChoice(a.choice, family) : null;
      if (a?.verdict !== "decide" || to === null) {
        const why = a === undefined || a.verdict === "decide" ? "no clear choice" : a.why || a.verdict;
        left.push(`${family.glob}: kept (${why})`);
        continue;
      }
      await this.d
        .recordJudged?.(project, card, q, a)
        .catch((e: unknown) =>
          this.d.warn(
            `The judge's decision on ${card.id}'s write scope could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      if (to.length === 0) {
        lines.push(`${family.glob}: kept, decided by the judge: ${a.rationale}`);
        continue;
      }
      scope = replaceEntry(scope, family.glob, to);
      lines.push(`${family.glob}: narrowed to ${to.join(", ")}, decided by the judge: ${a.rationale}`);
    }
    if (left.length > 0) {
      await this.post(
        project,
        card,
        `### Write scope: folder kept\n\nThe judge did not narrow:\n\n${left.map((l) => `- ${l}`).join("\n")}`,
      );
      this.d.note(project.slug, `${card.id} keeps its folder write scope: ${left.join("; ")}`);
    }
    if (lines.length > 0 && JSON.stringify(scope) === JSON.stringify(card.writeScope))
      await this.post(project, card, `### Write scope kept\n\n${lines.map((l) => `- ${l}`).join("\n")}`);
    const updated = await this.apply(project, card, scope, lines, "boros and its judge narrowed");
    if (updated) this.rememberNarrowed(project.slug, card, updated);
  }

  /**
   * A scope narrowed at start counts as the one the last refresh left: the next refresh reads only later merges, and
   * never lists the split's folder again.
   */
  private rememberNarrowed(project: string, before: Card, after: Card): void {
    const last = this.last(project, before.id);
    if (last && JSON.stringify(last.scope) === JSON.stringify(before.writeScope))
      this.remember(project, before.id, { ...last, scope: after.writeScope });
  }

  /**
   * The card as it is now, when the refresh computed from `card` still applies to it; null when it no longer does: it
   * was closed meanwhile (never rewritten), or its write scope was edited (refreshed again at the next pass).
   */
  private now(project: Project, card: Card): Card | null {
    const now = this.d.current?.(project.slug, card.id) ?? card;
    if (closed(now.status)) return null;
    return JSON.stringify(now.writeScope) === JSON.stringify(card.writeScope) ? now : null;
  }

  /**
   * Save a new write scope: posted on the card and recorded in the undo log. Unchanged, nothing happens. Only the
   * write scope changes: the rest of the card (its status above all) is the one it has now (FIX-131). Resolves with
   * null, writing nothing, when the refresh no longer applies to the card (see `now`).
   */
  private async apply(
    project: Project,
    card: Card,
    scope: string[],
    lines: string[],
    who: string,
  ): Promise<Card | null> {
    if (JSON.stringify(scope) === JSON.stringify(card.writeScope)) return card;
    const now = this.now(project, card);
    if (!now) return null;
    const updated = Card.parse({ ...now, writeScope: scope });
    await this.d.save(project, updated);
    const list = lines.map((l) => `- ${l}`).join("\n");
    this.d.audit(
      project,
      card.id,
      `${who} ${card.id}'s write scope to follow the code: ${lines.join("; ")}`,
      now,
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
          // A card closed or edited while the judge decided keeps what it has now.
          const now = this.now(project, card);
          if (!now) return;
          await this.d.setStatus(project, now, "blocked");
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
    if (!updated) return;
    this.remember(project.slug, card.id, { sha, scope: updated.writeScope, keep: [...kept] });
    this.recordFamilies(project.slug, updated, result.families);
  }
}

const NARROW = "Narrow to";

/** A scope with `entry` replaced, in its place, by `to` (paths it already holds are not repeated). */
function replaceEntry(scope: string[], entry: string, to: string[]): string[] {
  const at = scope.indexOf(entry);
  const rest = scope.filter((p) => p !== entry);
  return [
    ...rest.slice(0, Math.max(0, at)),
    ...to.filter((p) => !rest.includes(p)),
    ...rest.slice(Math.max(0, at)),
  ];
}

/** The first lines of each member, quoted with a narrowing question: all a narrowing reads of the files. */
function excerpts(members: string[], lines: (member: string) => string | null): string | undefined {
  const parts = members.flatMap((m) => {
    const head = lines(m);
    return head ? [`#### ${m}`, "~~~", head, "~~~"] : [];
  });
  return parts.length > 0 ? ["First lines of each file:", ...parts].join("\n") : undefined;
}
const keepGlob = (glob: string): string => `Keep ${glob}`;

/**
 * The members a judge's choice narrows a family to: `[]` to keep the folder, null when the choice is unclear or names
 * a path outside the family (nothing is added to a scope without a decision).
 */
export function narrowChoice(choice: string, family: Family): string[] | null {
  if (same(choice, keepGlob(family.glob))) return [];
  const m = /^\s*narrow to:?\s*(.+)$/is.exec(choice);
  if (!m?.[1]) return null;
  const asked = m[1]
    .split(/[,\n]/)
    .map((p) => p.trim().replace(/^[-*`\s]+|[`.\s]+$/g, ""))
    .filter((p) => p !== "");
  const to = asked.map((p) => family.members.find((x) => x === p) ?? namedMembers(p, family.members)[0]);
  if (to.length === 0 || to.some((p) => p === undefined)) return null;
  return [...new Set(to as string[])];
}

/**
 * Whether a write scope may hold every successor of a split file: two or more plain paths of the card's repository
 * in one folder. Others are never read for it.
 */
function mayHoldFamily(card: Card): boolean {
  const dirs = new Map<string, number>();
  for (const entry of card.writeScope) {
    const { repo, glob } = parseScope(entry, card.repo);
    if (repo !== card.repo || isGlob(glob)) continue;
    const dir = glob.includes("/") ? glob.slice(0, glob.lastIndexOf("/")) : "";
    const n = (dirs.get(dir) ?? 0) + 1;
    if (n >= 2) return true;
    dirs.set(dir, n);
  }
  return false;
}

function same(a: string, b: string): boolean {
  const norm = (t: string) =>
    t
      .trim()
      .toLowerCase()
      .replace(/[.\s]+$/, "");
  return norm(a) === norm(b);
}
