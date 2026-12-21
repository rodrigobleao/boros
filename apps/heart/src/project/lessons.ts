import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type Card,
  type CardStatus,
  closesCardIssue,
  type EventName,
  type Project,
  type Settings,
} from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import type { CardIds } from "../db/card-ids";
import type { Db } from "../db/database";
import { Git } from "../git";
import type { CardRunner } from "../pipeline/runner";
import { worktreeFolder } from "../provisioning/worktrees";
import { effectiveRisk } from "../scheduler/risk";
import { parseScope } from "../scheduler/scope";
import {
  type AreaRules,
  foldLegacy,
  isLessonFile,
  LESSONS_DIR,
  lessonItems,
  lessonKey,
  oneLine,
  type PlacedLesson,
  placeItems,
  projectAreas,
} from "./lesson-areas";
import { coveringLine } from "./lesson-dedupe";

/**
 * The single rules file project lessons lived in before they were split by area (HEART-178, ADR 0085). Lessons now
 * live in `.claude/rules/lessons/` (lesson-areas.ts), standard Claude Code rules files, so they work with or without
 * boros; a lessons pull request moves whatever this file still holds into them and deletes it.
 */
export const LESSONS_FILE = ".claude/rules/lessons.md";

/** The acceptance criteria of a lessons card: only what a test or the reviewer can check, never "CI is green" (FIX-239). */
export const LESSONS_ACCEPTANCE: readonly string[] = [
  "The pending lessons are in the lesson files of their areas.",
];

/** What a lessons card may write: the area files, and the legacy single file it empties. */
export const LESSONS_WRITE_SCOPE: readonly string[] = [`${LESSONS_DIR}/**`, LESSONS_FILE];

const HEADER = `# Lessons learned

Short rules learned while working on this project. Keep each one specific and actionable; remove it when it is no
longer true.
`;

/** Pending lessons that make a lessons pull request at once. */
export const LESSONS_THRESHOLD = 10;
/** How long a lesson waits for others, and how long a failed lessons pull request waits to be tried again. */
export const LESSONS_INTERVAL_MS = 24 * 60 * 60_000;
/** Refusals (by the review or the user) after which a lesson is no longer proposed. */
export const LESSONS_MAX_REJECTIONS = 3;

/**
 * The subject of the commit in which the heart used to add a card's project lessons to its branch. Card branches no
 * longer get one; branches pushed before still hold theirs, which must not count as the fang's change.
 */
export const lessonsCommit = (cardId: string): string => `docs(${cardId}): lessons learned`;

/** The lines a unified diff adds and removes (headers excluded). */
function diffLines(diff: string): { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (line.startsWith("diff ")) inHunk = false;
    else if (inHunk && line.startsWith("+")) added.push(line.slice(1));
    else if (inHunk && line.startsWith("-")) removed.push(line.slice(1));
  }
  return { added, removed };
}

const counts = (lines: string[]): Map<string, number> => {
  const map = new Map<string, number>();
  for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
  return map;
};

/**
 * Whether a branch's change of the lessons file is only what the heart added in its own lessons commits
 * (`heartDiffs`). `branchDiff` is the branch's diff of the file against its merge base and `content` the file on the
 * branch now. The branch removes no line, adds no line the heart did not add, and still holds every line the heart
 * added (a line the default branch also gained since, such as the file's header, need not be in `branchDiff`).
 */
export function onlyHeartLessons(branchDiff: string, heartDiffs: string[], content: string): boolean {
  const branch = diffLines(branchDiff);
  if (branch.removed.length > 0) return false;
  // A retried card can get the same lesson from several of the heart's commits (a fang may have dropped it between
  // runs): a line counts as many times as one commit added it, not the sum over commits.
  const heart = new Map<string, number>();
  for (const d of heartDiffs)
    for (const [line, n] of counts(diffLines(d).added)) heart.set(line, Math.max(heart.get(line) ?? 0, n));
  const added = counts(branch.added);
  for (const [line, n] of added) if (n > (heart.get(line) ?? 0)) return false;
  const present = counts(content.split("\n"));
  for (const [line, n] of heart) if ((present.get(line) ?? 0) < n) return false;
  return true;
}

/** A lesson waiting for the next lessons pull request. */
export interface PendingLesson {
  text: string;
  card: string;
}

/** A lesson that was not added because a line of the file (or an earlier lesson of the batch) already covers it. */
export interface CoveredLesson extends PendingLesson {
  line: string;
}

/**
 * The lessons that the file's content (null: no file yet) does not hold, each once, and those left out because a line
 * covers them: the same words, or word overlap of at least 0.6 (lesson-dedupe.ts).
 */
export function splitLessons(
  content: string | null,
  lessons: PendingLesson[],
): { fresh: PendingLesson[]; covered: CoveredLesson[] } {
  const lines = lessonItems(content);
  const known = new Set(lines.map(lessonKey));
  const fresh: PendingLesson[] = [];
  const covered: CoveredLesson[] = [];
  for (const lesson of lessons) {
    const key = lessonKey(lesson.text);
    if (!key || known.has(key)) continue;
    known.add(key);
    const line = coveringLine(lesson.text, lines);
    if (line !== undefined) {
      covered.push({ ...lesson, line });
      continue;
    }
    fresh.push(lesson);
    lines.push(lesson.text);
  }
  return { fresh, covered };
}

/** The lessons that the file's content (null: no file yet) does not hold or nearly hold, each once. */
export function freshLessons(content: string | null, lessons: PendingLesson[]): PendingLesson[] {
  return splitLessons(content, lessons).fresh;
}

/**
 * Append a card's lessons to one rules file in a worktree (the legacy single file unless another is named). Returns
 * false when there was nothing new.
 */
export function appendLessons(
  worktree: string,
  cardId: string,
  lessons: string[],
  path = LESSONS_FILE,
): boolean {
  const file = join(worktree, path);
  const content = existsSync(file) ? readFileSync(file, "utf8") : null;
  const fresh = freshLessons(
    content,
    lessons.map((text) => ({ text, card: cardId })),
  );
  if (fresh.length === 0) return false;
  const current = content ?? HEADER;
  const lines = fresh.map((l) => `- ${oneLine(l.text)} (${l.card})`).join("\n");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${current.trimEnd()}\n${current.includes("\n- ") ? "" : "\n"}${lines}\n`);
  return true;
}

interface LessonRow extends PendingLesson {
  key: string;
}

/** Project lessons the heart keeps until a lessons pull request merges them, per repository. */
export class LessonStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {}

  /** Keep a card's lessons; one that is already waiting is not kept twice. */
  add(project: string, repo: string, card: string, texts: string[]): void {
    for (const text of texts.map(oneLine)) {
      const key = lessonKey(text);
      if (!key) continue;
      this.db.run(
        "INSERT OR IGNORE INTO lessons (project, repo, key, text, card_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        project,
        repo,
        key,
        text,
        card,
        this.now().toISOString(),
      );
    }
  }

  /** The waiting lessons of a repository, oldest first. */
  pending(project: string, repo: string): LessonRow[] {
    return this.db.all<LessonRow>(
      "SELECT key, text, card_id AS card FROM lessons WHERE project = ? AND repo = ? ORDER BY created_at, rowid",
      project,
      repo,
    );
  }

  /**
   * The repositories whose lessons pull request is due: enough lessons wait, or the oldest has waited a day. After a
   * failed one, nothing is due for a day, however many wait; and a project that got `perDay` lessons pull requests in
   * the last day gets no other until the day is over (ADR 0115).
   */
  due(perDay = Number.POSITIVE_INFINITY): Array<{ project: string; repo: string }> {
    const dayAgo = new Date(this.now().getTime() - LESSONS_INTERVAL_MS).toISOString();
    return this.db
      .all<{ project: string; repo: string; n: number; oldest: string }>(
        "SELECT project, repo, COUNT(*) AS n, MIN(created_at) AS oldest FROM lessons GROUP BY project, repo",
      )
      .filter((r) => r.n >= LESSONS_THRESHOLD || r.oldest <= dayAgo)
      .filter((r) => {
        const failed = this.db.kvGet(failedKey(r.project, r.repo));
        return failed === null || failed <= dayAgo;
      })
      .filter((r) => this.startedToday(r.project) < perDay)
      .map(({ project, repo }) => ({ project, repo }));
  }

  /** A lessons pull request of the project was opened: it counts against the day's upkeep (ADR 0115). */
  started(project: string): void {
    const recent = this.recentStarts(project);
    this.db.kvSet(startedKey(project), [...recent, this.now().toISOString()].join("\n"));
  }

  /** Lessons pull requests the project got in the last day. */
  startedToday(project: string): number {
    return this.recentStarts(project).length;
  }

  /** The start times of the last day, one ISO time per line of the kv record. */
  private recentStarts(project: string): string[] {
    const dayAgo = this.now().getTime() - LESSONS_INTERVAL_MS;
    return (this.db.kvGet(startedKey(project)) ?? "").split("\n").filter((at) => Date.parse(at) > dayAgo);
  }

  /** The lessons are merged (or already in the file): forget them. */
  published(project: string, repo: string, lessons: LessonRow[]): void {
    for (const l of lessons) this.remove(project, repo, l.key);
    this.db.run("DELETE FROM kv WHERE key = ?", failedKey(project, repo));
  }

  /** The pull request did not merge for a reason that says nothing about the lessons: try again in a day. */
  failed(project: string, repo: string): void {
    this.db.kvSet(failedKey(project, repo), this.now().toISOString());
  }

  /** The lessons were refused. Returns those refused too often, which are dropped. */
  rejected(project: string, repo: string, lessons: LessonRow[]): PendingLesson[] {
    this.failed(project, repo);
    const dropped: PendingLesson[] = [];
    for (const l of lessons) {
      this.db.run(
        "UPDATE lessons SET rejections = rejections + 1 WHERE project = ? AND repo = ? AND key = ?",
        project,
        repo,
        l.key,
      );
      const row = this.db.get<{ rejections: number }>(
        "SELECT rejections FROM lessons WHERE project = ? AND repo = ? AND key = ?",
        project,
        repo,
        l.key,
      );
      if (!row || row.rejections < LESSONS_MAX_REJECTIONS) continue;
      this.remove(project, repo, l.key);
      dropped.push(l);
    }
    return dropped;
  }

  /** Lines a merged lessons pull request added to one lesson file. */
  added(project: string, repo: string, file: string, lines: number): void {
    if (lines > 0)
      this.db.kvSet(addedKey(project, repo, file), String(this.addedSince(project, repo, file) + lines));
  }

  /** Lines added to a lesson file since its last consolidation card. */
  addedSince(project: string, repo: string, file: string): number {
    return Number(this.db.kvGet(addedKey(project, repo, file)) ?? 0) || 0;
  }

  /** A consolidation card of the file was created: count from zero. */
  consolidated(project: string, repo: string, file: string): void {
    this.db.run("DELETE FROM kv WHERE key = ?", addedKey(project, repo, file));
  }

  private remove(project: string, repo: string, key: string): void {
    this.db.run("DELETE FROM lessons WHERE project = ? AND repo = ? AND key = ?", project, repo, key);
  }
}

const addedKey = (project: string, repo: string, file: string): string =>
  `lessons.added:${project}/${repo}:${file}`;
const failedKey = (project: string, repo: string): string => `lessons.failed:${project}/${repo}`;
const startedKey = (project: string): string => `lessons.started:${project}`;

export interface LessonsDeps {
  db: Db;
  store: LessonStore;
  backend: CardsBackend;
  cardIds: CardIds;
  runner: Pick<CardRunner, "review" | "waitForChecks">;
  worktreesDir: string;
  projects: () => Project[];
  cards: (project: Project) => Promise<Card[]>;
  setCardStatus: (project: Project, card: Card, status: CardStatus) => Promise<void>;
  /** The card's status as the heart knows it now: the user may cancel it while it waits. */
  cardStatus: (project: string, card: string) => CardStatus | null;
  /** The scope settings: the project's own protected patterns make a card high risk. */
  scope: () => Settings["scope"];
  /** Where lessons go: the area rules, and when an area file is consolidated. */
  lessons: () => Settings["lessons"];
  /** The configured default card budget (`cards.defaultTokenBudget`): a heart-made card gets it like any other card. */
  defaultTokenBudget: () => number;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  mergeLock: <T>(fn: () => Promise<T>) => Promise<T>;
  merged: (project: Project) => void;
  problem: (e: unknown, where: string) => void;
  now: () => Date;
}

type Repo = Project["repos"][number];

/** A lesson file a consolidation card covers: the file, and the cap it must get under when it passed it. */
interface Consolidation {
  file: string;
  maxLines: number | null;
}

const CONSOLIDATION_TITLE = "Consolidate the lessons learned in ";

/** The title of a consolidation card: the lesson files it covers (ADR 0115: one card covers every file due). */
export const consolidationTitle = (...files: string[]): string => `${CONSOLIDATION_TITLE}${files.join(", ")}`;

/** Whether a card is a consolidation card of lesson files. */
const isConsolidation = (card: Pick<Card, "title">): boolean => card.title.startsWith(CONSOLIDATION_TITLE);

/** What writing a batch of lessons into a worktree did. */
interface Layout {
  /** Where each new lesson went. */
  placed: PlacedLesson[];
  /** Lessons moved out of the legacy single file, and those dropped as repeats. */
  moved: PlacedLesson[];
  dropped: string[];
  /** Every lesson file of the worktree afterwards, by repository path. */
  files: Map<string, string>;
}

/** The lesson files of a worktree, by repository path. */
function readLessonFiles(worktree: string): Map<string, string> {
  const files = new Map<string, string>();
  const dir = join(worktree, LESSONS_DIR);
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir).sort())
    if (name.endsWith(".md")) files.set(`${LESSONS_DIR}/${name}`, readFileSync(join(dir, name), "utf8"));
  return files;
}

/**
 * Write lessons into a worktree's lesson files by area. Lessons the legacy single file still holds are moved into
 * them first, and the legacy file is deleted, so a branch made on an older layout never brings it back.
 */
export function writeLessons(worktree: string, lessons: PendingLesson[], rules: AreaRules): Layout {
  const files = readLessonFiles(worktree);
  const before = new Map(files);
  const legacy = join(worktree, LESSONS_FILE);
  const folded = existsSync(legacy) ? foldLegacy(readFileSync(legacy, "utf8"), files, rules) : null;
  if (folded) rmSync(legacy);
  const placed = placeItems(
    files,
    lessons.map((l) => `${oneLine(l.text)} (${l.card})`),
    rules,
  );
  mkdirSync(join(worktree, LESSONS_DIR), { recursive: true });
  for (const [file, content] of files)
    if (before.get(file) !== content) writeFileSync(join(worktree, file), content);
  return { placed, moved: folded?.moved ?? [], dropped: folded?.dropped ?? [], files };
}

/** Every lesson a branch already holds, in its lesson files and the legacy single file, as one list. */
async function knownLessons(git: Git, ref: string): Promise<string> {
  const listed = await git.tryRun("ls-tree", "--name-only", `${ref}:${LESSONS_DIR}`);
  const paths = [
    LESSONS_FILE,
    ...(listed.ok
      ? listed.out
          .split("\n")
          .filter(Boolean)
          .map((n) => `${LESSONS_DIR}/${n}`)
      : []),
  ].filter((p) => p === LESSONS_FILE || isLessonFile(p));
  const items: string[] = [];
  for (const path of paths) {
    const file = await git.tryRun("show", `${ref}:${path}`);
    if (file.ok) items.push(...lessonItems(file.out));
  }
  return items.map((i) => `- ${i}`).join("\n");
}

const countBy = (placed: PlacedLesson[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const p of placed) counts.set(p.file, (counts.get(p.file) ?? 0) + 1);
  return counts;
};

/** The pull request's account of a layout: the lessons by file, what moved out of the legacy file, and what not. */
function describeLayout(layout: Layout, covered: CoveredLesson[]): string[] {
  const byFile = new Map<string, string[]>();
  for (const p of layout.placed) byFile.set(p.file, [...(byFile.get(p.file) ?? []), p.item]);
  return [
    "Lessons added, by area file:",
    ...[...byFile].flatMap(([file, items]) => ["", `\`${file}\`:`, "", ...items.map((i) => `- ${i}`)]),
    ...(layout.moved.length > 0 || layout.dropped.length > 0
      ? [
          "",
          `\`${LESSONS_FILE}\` is deleted: its ${layout.moved.length} lessons moved into the area files.`,
          ...(layout.dropped.length > 0
            ? ["", "Dropped as repeats of a lesson already kept:", "", ...layout.dropped.map((d) => `- ${d}`)]
            : []),
        ]
      : []),
    ...(covered.length > 0
      ? [
          "",
          "Not added, a line of the files already covers them:",
          "",
          ...covered.map((c) => `- ${c.text} (${c.card}) — covered by: ${c.line}`),
        ]
      : []),
  ];
}

/**
 * The periodic lessons pull request: the waiting lessons of a repository, appended by the heart to its rules file on
 * a branch of their own, recorded as a `LESSONS-N` card. It merges after review and green CI. Whatever stops it,
 * the lessons stay for a later one.
 */
export class LessonsService {
  private readonly publishing = new Map<string, Promise<void>>();

  constructor(private readonly d: LessonsDeps) {}

  isBusy(): boolean {
    return this.publishing.size > 0;
  }

  /** The pull requests under way. */
  running(): Array<Promise<void>> {
    return [...this.publishing.values()];
  }

  /**
   * Start the lessons pull requests that are due, one per repository at a time, in the background. `mayStart` is the
   * economy's word on a card: lessons of a project that may not start it now keep waiting.
   */
  publishDue(mayStart: (card: Card) => boolean): void {
    const perDay = this.d.lessons().cardsPerDay;
    /** Pull requests started by this pass, per project: they count against the day before their card exists. */
    const startedNow = new Map<string, number>();
    for (const due of this.d.store.due(perDay)) {
      const key = `${due.project}/${due.repo}`;
      if (this.publishing.has(key)) continue;
      // At most `cardsPerDay` lessons pull requests a day per project (ADR 0115).
      const started = startedNow.get(due.project) ?? 0;
      if (this.d.store.startedToday(due.project) + started >= perDay) continue;
      const project = this.d.projects().find((p) => p.slug === due.project);
      const repo = project?.repos.find((r) => r.name === due.repo);
      // Kept: the project or repository may be registered again.
      if (!project || !repo) continue;
      if (!mayStart(this.draft(project, repo, "LESSONS-0"))) continue;
      const run = this.publish(project, repo)
        .catch((e: unknown) => {
          this.d.store.failed(project.slug, repo.name);
          this.d.problem(e, `lessons of ${key}`);
        })
        .finally(() => this.publishing.delete(key));
      this.publishing.set(key, run);
      startedNow.set(due.project, started + 1);
    }
  }

  private async publish(project: Project, repo: Repo): Promise<void> {
    const lessons = this.d.store.pending(project.slug, repo.name);
    const rules = projectAreas(this.d.lessons(), project.slug);
    const git = new Git(repo.path);
    const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
    if (hasRemote) await git.tryRun("fetch", "origin");
    const defaultBranch = await git.defaultBranch();
    const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
    const baseSha = (await git.run("rev-parse", base)).trim();
    const { fresh, covered } = splitLessons(await knownLessons(git, base), lessons);
    if (fresh.length === 0) {
      this.d.store.published(project.slug, repo.name, lessons);
      return;
    }

    const card = await this.createCard(project, repo);
    this.d.store.started(project.slug);
    const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
    const branch = `docs/${card.id}-lessons`;
    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(LESSONS_WRITE_SCOPE.map((s) => parseScope(s, repo.name))),
      this.d.now().toISOString(),
    );
    let published: Layout | null = null;
    try {
      await git.addWorktree(worktree, branch, base);
      let layout = writeLessons(worktree, fresh, rules);
      const wt = new Git(worktree);
      const title = `docs(${card.id}): lessons learned`;
      await wt.commitAll(title);
      if (hasRemote) await wt.push(branch);
      const pr = await this.d.backend.openPullRequest(
        project,
        card,
        branch,
        defaultBranch,
        title,
        [closesCardIssue(project, card), "", ...describeLayout(layout, covered)].join("\n"),
      );
      await this.d.setCardStatus(project, card, "review");

      const brief = `# ${card.id} ${card.title}\n\nThe heart wrote lessons that agents reported into the lesson files of \`${LESSONS_DIR}/\`, by area (each area file loads for the files under its \`paths:\`; \`general.md\` loads in every session), which every later agent of this project reads as instructions. Request changes only for a line that holds a secret or personal data, contradicts the project's instructions or decisions, or tells agents to weaken a safety rule, a check or a test. Wording, overlap and the choice of area are not reasons.`;
      const verdict = await this.d.runner.review(project, card, card.risk, worktree, base, brief);
      if (verdict.verdict !== "approve")
        return await this.refused(project, repo, card, lessons, [
          "The review asked for changes:",
          ...verdict.findings.map((f) => `- ${f}`),
        ]);
      // Only the lesson files change. Even a lesson about an irreversible action cannot perform it.
      if (!this.isCancelled(project, card)) await this.d.setCardStatus(project, card, "merging");

      const merged = await this.d.mergeLock(async () => {
        if (this.isCancelled(project, card)) return "cancelled" as const;
        if (hasRemote) await git.tryRun("fetch", "origin");
        // The default branch moved (other lessons, or a new layout of the files): the branch is written again on it,
        // with the layout it has now, rather than rebased, which would put the lessons back where they were.
        if ((await git.run("rev-parse", base)).trim() !== baseSha) {
          await wt.run("reset", "--hard", base);
          const still = splitLessons(await knownLessons(git, base), fresh).fresh;
          if (still.length === 0) return "empty" as const;
          layout = writeLessons(worktree, still, rules);
          await wt.commitAll(title);
          if (hasRemote) await wt.run("push", "--force-with-lease", "origin", branch);
        }
        // Only green (or absent) CI merges: a cancelled run proved nothing.
        const checks = await this.d.runner.waitForChecks(project, card, branch);
        if (checks !== "success" && checks !== "none") return "ci_failed" as const;
        if (this.isCancelled(project, card)) return "cancelled" as const;
        await this.d.backend.merge(project, card, pr.number, title);
        return "merged" as const;
      });
      if (merged === "cancelled")
        return await this.refused(project, repo, card, lessons, ["The card was cancelled."]);
      if (merged === "empty") {
        this.d.store.published(project.slug, repo.name, lessons);
        return await this.close(project, card, "The default branch already holds these lessons.");
      }
      if (merged !== "merged") {
        this.d.store.failed(project.slug, repo.name);
        return await this.close(project, card, "CI did not pass.");
      }
      this.d.store.published(project.slug, repo.name, lessons);
      for (const [file, n] of countBy(layout.placed)) this.d.store.added(project.slug, repo.name, file, n);
      await this.d.setCardStatus(project, card, "done");
      this.d.notify("card.finished", `${card.id} merged`, card.title, `/p/${project.slug}`);
      this.d.merged(project);
      published = layout;
    } catch (e) {
      await this.close(project, card, `It failed: ${e instanceof Error ? e.message : String(e)}`).catch(
        (closing: unknown) => this.d.problem(closing, `closing ${card.id}`),
      );
      throw e;
    } finally {
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      await git.removeWorktree(worktree);
    }
    // After the merge is recorded: a failure here must not turn a merged lessons card into a failed one.
    if (published)
      await this.consolidateIfDue(project, repo, published.files).catch((e: unknown) =>
        this.d.problem(e, `consolidation card of ${project.slug}/${repo.name}`),
      );
  }

  /**
   * One consolidation card covers every lesson file due (ADR 0115): a file is due once `consolidateAfter` lines were
   * added to it since its last card, or once it holds more than `maxLines` lessons. A project gets at most
   * `cardsPerDay` consolidation cards a day; a file an open consolidation card covers waits for it, and every file
   * waits while another lessons pull request of the repository is open (the counts are kept). The card is an ordinary
   * Ready card: no other card depends on it or waits for the files.
   */
  private async consolidateIfDue(project: Project, repo: Repo, files: Map<string, string>): Promise<void> {
    const { consolidateAfter, maxLines, cardsPerDay } = this.d.lessons();
    const own = `${project.slug}/${repo.name}`;
    // This pull request is still registered while it finishes: any other entry of the repository is open.
    if ([...this.publishing.keys()].some((k) => k !== own)) return;
    const consolidations = (await this.d.cards(project)).filter(isConsolidation);
    const covered = new Set(
      consolidations
        .filter((c) => c.status !== "done" && c.status !== "cancelled")
        .flatMap((c) => c.writeScope),
    );
    const due: Consolidation[] = [];
    for (const [file, content] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      const added = this.d.store.addedSince(project.slug, repo.name, file);
      const size = lessonItems(content).length;
      if (added < consolidateAfter && size <= maxLines) continue;
      if (covered.has(file)) continue;
      due.push({ file, maxLines: size > maxLines ? maxLines : null });
    }
    if (due.length === 0) return;
    const dayAgo = this.d.now().getTime() - LESSONS_INTERVAL_MS;
    if (consolidations.filter((c) => Date.parse(c.createdAt) > dayAgo).length >= cardsPerDay) return;
    await this.createCard(project, repo, due);
    for (const { file } of due) this.d.store.consolidated(project.slug, repo.name, file);
  }

  /** The card a lessons pull request (or a lesson file's consolidation) is recorded as, with the risk boros enforces. */
  private draft(
    project: Project,
    repo: Repo,
    id: string,
    consolidation: Consolidation[] | null = null,
  ): Card {
    const card: Card = {
      id,
      title: consolidation
        ? consolidationTitle(...consolidation.map((c) => c.file))
        : "Add the lessons learned to the project's rules",
      project: project.slug,
      repo: repo.name,
      type: "docs",
      risk: "low",
      status: consolidation ? "ready" : "in_progress",
      version: "lessons",
      priorityCritical: false,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: consolidation ? consolidation.map((c) => c.file) : [...LESSONS_WRITE_SCOPE],
      tokenBudget: this.d.defaultTokenBudget(),
      acceptance: consolidation
        ? consolidation.flatMap((c) => [
            `Lines of \`${c.file}\` that say the same are merged into one, and lines that are no longer true are removed.`,
            ...(c.maxLines === null ? [] : [`\`${c.file}\` holds at most ${c.maxLines} lessons.`]),
          ])
        : [...LESSONS_ACCEPTANCE],
      references: [],
      createdAt: this.d.now().toISOString(),
    };
    return { ...card, risk: effectiveRisk(card, project.slug, { scope: this.d.scope() }) };
  }

  private async createCard(
    project: Project,
    repo: Repo,
    consolidation: Consolidation[] | null = null,
  ): Promise<Card> {
    const existing = (await this.d.cards(project)).map((c) => c.id);
    // A consolidation is an ordinary card a fang carries out: a LESSONS id is never started by the scheduler.
    const [id = ""] = this.d.cardIds.assign(project.slug, existing, [consolidation ? "DOCS-?" : "LESSONS-?"]);
    try {
      return await this.d.backend.createCard(project, {
        ...this.draft(project, repo, id, consolidation),
        issueIdentity: true,
      });
    } catch (e) {
      this.d.cardIds.release(project.slug, [id]);
      throw e;
    }
  }

  private isCancelled(project: Project, card: Card): boolean {
    return this.d.cardStatus(project.slug, card.id) === "cancelled";
  }

  private async refused(
    project: Project,
    repo: Repo,
    card: Card,
    lessons: LessonRow[],
    why: string[],
  ): Promise<void> {
    const dropped = this.d.store.rejected(project.slug, repo.name, lessons);
    await this.close(
      project,
      card,
      [
        ...why,
        ...(dropped.length > 0
          ? [
              "",
              `Refused ${LESSONS_MAX_REJECTIONS} times, no longer proposed:`,
              ...dropped.map((l) => `- ${l.text} (${l.card})`),
            ]
          : []),
      ].join("\n"),
    );
  }

  /** End a lessons card that did not merge: its pull request is closed, never left blocked for someone to retry. */
  private async close(project: Project, card: Card, why: string): Promise<void> {
    await this.d.backend.comment(project, card, `### The lessons were not merged\n\n${why}`);
    if (!this.isCancelled(project, card)) await this.d.setCardStatus(project, card, "cancelled");
  }
}
