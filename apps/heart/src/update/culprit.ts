import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { z } from "zod";
import type { CardsBackend } from "../core/backend";
import { Git } from "../git";
import { type BlockCause, stopComment } from "../pipeline/recovery";

/**
 * The self-update safety net, part 1 (HEART-96, ADR 0082): a boros release that was rolled back, or refused because it
 * did not load, is traced to the cards merged since the release that ran before it. With exactly one, boros reverts
 * that card's squash commit on main through the pipeline (CI green, no review round), reopens the card as blocked
 * (`broke_self_update`) and runs it again from the new main with the failure as its brief. With several, nothing is
 * reverted and the incident lists them. Every outcome is one incident, notified once and passively.
 */

/** The cause a culprit card is blocked with. */
export const BROKE_SELF_UPDATE: BlockCause = "broke_self_update";
/** The detector name of a broken release's incident. */
export const CULPRIT_DETECTOR = "self-update.culprit";
/** Releases a card may break before it is no longer run again automatically. */
export const MAX_BROKEN_RELEASES = 2;
/** How much of a failure's log the card's stop comment and the brief keep. */
const LOG_CHARS = 4_000;

/** kv key of a broken release's handling, by its failing commit: a restart resumes it, and it is never done twice. */
export const jobKey = (to: string): string => `self-update.culprit.job:${to}`;
/** kv key of how many releases a card broke (kept after the card is done: its recovery record is not). */
export const breaksKey = (project: string, card: string): string =>
  `self-update.culprit.breaks:${project}/${card}`;

/** The subject of a card's squash commit: `type(ID): …` (a revert, `Revert "…"`, is none). */
const CARD_SUBJECT = /^[a-z]+\(([A-Z][A-Z0-9]*-\d+)\)!?:/;

/** A release that broke: rolled back by the boot guard, or refused because it did not load. */
export const BrokenRelease = z.object({
  kind: z.enum(["rolled_back", "load_check"]),
  /** The commit that ran before: the previous good release. */
  from: z.string().min(7),
  /** The failing release's commit. */
  to: z.string().min(7),
  /** Its tag, or its short commit. */
  name: z.string(),
  /** The step that failed, in one line. */
  step: z.string(),
  /** What the load check (the boot probe or the smoke test) printed. */
  log: z.string(),
});
export type BrokenRelease = z.infer<typeof BrokenRelease>;

const Merged = z.object({ id: z.string(), sha: z.string(), subject: z.string() });
export type MergedCard = z.infer<typeof Merged>;

const Job = z.object({
  release: BrokenRelease,
  stage: z.enum(["new", "opened", "ended"]),
  culprit: Merged.nullable().default(null),
  pr: z.object({ number: z.number().int(), url: z.string(), branch: z.string() }).nullable().default(null),
});
type Job = z.infer<typeof Job>;

/** The cards merged into main between two commits, newest first; null when git cannot tell. */
export async function mergedCards(git: Git, from: string, to: string): Promise<MergedCard[] | null> {
  const r = await git.tryRun("log", "--first-parent", "--format=%H%x09%s", `${from}..${to}`);
  if (!r.ok) return null;
  const seen = new Set<string>();
  const cards: MergedCard[] = [];
  for (const line of r.out.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const sha = line.slice(0, tab);
    const subject = line.slice(tab + 1);
    const id = CARD_SUBJECT.exec(subject)?.[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cards.push({ id, sha, subject });
  }
  return cards;
}

/** What the incident of a broken release says. */
export interface CulpritReport {
  /** The failing commit: one incident per broken release. */
  key: string;
  card: string | null;
  title: string;
  body: string;
}

export interface CulpritDeps {
  kvGet: (key: string) => string | null;
  kvSet: (key: string, value: string) => void;
  /** boros's own project and repository, or null when this heart has none registered. */
  boros: () => { project: Project; repo: Project["repos"][number] } | null;
  cards: (project: Project) => Promise<Card[]>;
  backend: Pick<CardsBackend, "openPullRequest" | "merge" | "comment">;
  /** CI on a branch, as cards wait for it (a red CI is judged by why it is red). */
  waitForChecks: (
    project: Project,
    card: Card,
    branch: string,
  ) => Promise<"success" | "failure" | "cancelled" | "none">;
  mergeLock: <T>(fn: () => Promise<T>) => Promise<T>;
  setCardStatus: (project: Project, card: Card, status: "blocked" | "ready") => Promise<void>;
  /** Store the card's stop: its cause and why, and whether it runs again (never through the due retries). */
  recordStop: (project: Project, card: Card, why: string, rerun: boolean) => void;
  /** Make the card start again from the default branch, on a new branch, with `brief` as why. */
  rerun: (project: Project, card: Card, brief: string) => Promise<void>;
  /** Open (or count) the broken release's incident and notify it. */
  report: (r: CulpritReport) => void;
  worktreesDir: string;
  warn: (line: string) => void;
}

/** Handles broken releases, one job per failing commit, kept in the kv table across restarts. */
export class CulpritService {
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly d: CulpritDeps) {}

  /** Whether a broken release was already taken (handled or under way). */
  known(to: string): boolean {
    return this.d.kvGet(jobKey(to)) !== null;
  }

  /** Take a broken release, once: false when it was already taken. Its handling runs at once. */
  take(release: BrokenRelease): boolean {
    if (this.known(release.to)) return false;
    this.save({ release, stage: "new", culprit: null, pr: null });
    void this.resume(release.to);
    return true;
  }

  /** Continue a job where it stopped (after a restart too); resolves when it ended or failed. */
  resume(to: string): Promise<void> {
    const pending = this.running.get(to);
    if (pending) return pending;
    const run = this.run(to)
      .catch((e: unknown) =>
        this.d.warn(`the broken release ${to.slice(0, 7)}: ${e instanceof Error ? e.message : String(e)}`),
      )
      .finally(() => this.running.delete(to));
    this.running.set(to, run);
    return run;
  }

  /** Jobs still under way: resumed at start. */
  pending(stored: Array<{ key: string; value: string }>): string[] {
    return stored.flatMap(({ value }) => {
      const job = parseJob(value);
      return job && job.stage !== "ended" ? [job.release.to] : [];
    });
  }

  /** Every job under way, for tests and the heart's idle(). */
  idle(): Promise<void> {
    return Promise.all([...this.running.values()]).then(() => {});
  }

  private load(to: string): Job | null {
    const raw = this.d.kvGet(jobKey(to));
    return raw ? parseJob(raw) : null;
  }

  private save(job: Job): void {
    this.d.kvSet(jobKey(job.release.to), JSON.stringify(job));
  }

  private end(job: Job, report: Omit<CulpritReport, "key">): void {
    this.save({ ...job, stage: "ended" });
    this.d.report({ key: job.release.to, ...report });
  }

  private async run(to: string): Promise<void> {
    const job = this.load(to);
    if (!job || job.stage === "ended") return;
    const own = this.d.boros();
    if (!own) return;
    const what = brokeText(job.release);
    if (job.stage === "new") {
      const git = new Git(own.repo.path);
      if ((await git.tryRun("remote", "get-url", "origin")).ok) await git.tryRun("fetch", "origin");
      const merged = await mergedCards(git, job.release.from, job.release.to);
      if (merged === null || merged.length !== 1) {
        const cards = merged ?? [];
        const why =
          merged === null
            ? `boros could not read the commits between ${job.release.from.slice(0, 7)} and ${job.release.name}`
            : cards.length === 0
              ? `no card was merged since ${job.release.from.slice(0, 7)}`
              : `${cards.length} cards were merged since ${job.release.from.slice(0, 7)}: ${cards.map((c) => c.id).join(", ")}`;
        this.end(job, {
          card: null,
          title: `${headline(job.release)}: nothing reverted`,
          body: `${what}. ${why}, so boros reverted nothing: one of them needs a fix.`,
        });
        return;
      }
      const [culprit] = merged;
      if (!culprit) return;
      const card = (await this.d.cards(own.project)).find((c) => c.id === culprit.id) ?? null;
      const revert = card ? await this.openRevert(own, card, culprit, job.release) : null;
      if (!card || typeof revert === "string") {
        const why = !card
          ? `its only card, ${culprit.id}, is not on boros's board`
          : `the revert of ${culprit.id} failed: ${revert}`;
        this.end(job, {
          card: culprit.id,
          title: `${headline(job.release)}: ${culprit.id} not reverted`,
          body: `${what}. ${why}. Its change stays on main: it needs a fix.`,
        });
        return;
      }
      if (!revert) return;
      const opened: Job = { ...job, stage: "opened", culprit, pr: revert };
      this.save(opened);
      await this.block(own.project, card, opened);
      await this.mergeRevert(own, opened);
      return;
    }
    if (job.stage === "opened") await this.mergeRevert(own, job);
  }

  /**
   * Revert the culprit's squash commit on a branch from main and open its pull request. Returns the pull request, or
   * why it could not be made.
   */
  private async openRevert(
    own: { project: Project; repo: Project["repos"][number] },
    card: Card,
    culprit: MergedCard,
    release: BrokenRelease,
  ): Promise<{ number: number; url: string; branch: string } | string> {
    const git = new Git(own.repo.path);
    const remote = (await git.tryRun("remote", "get-url", "origin")).ok;
    const main = await git.defaultBranch();
    const base = remote ? `origin/${main}` : main;
    const branch = `revert/${card.id}-${culprit.sha.slice(0, 7)}`;
    const worktree = join(this.d.worktreesDir, own.project.slug, `revert-${card.id}`);
    try {
      await git.addWorktree(worktree, branch, base);
      const wt = new Git(worktree);
      const reverted = await wt.tryRun("revert", "--no-edit", culprit.sha);
      if (!reverted.ok) {
        await wt.tryRun("revert", "--abort");
        return `it conflicts with ${main}: ${reverted.out.slice(-300)}`;
      }
      if (remote) await wt.push(branch);
      const pr = await this.d.backend.openPullRequest(
        own.project,
        card,
        branch,
        main,
        revertTitle(culprit),
        [
          `${brokeText(release)}.`,
          "",
          `${card.id} is the only card merged since the release that ran before (${release.from.slice(0, 7)}), so boros reverts its squash commit ${culprit.sha.slice(0, 7)} (HEART-96, ADR 0082). The card runs again from the new main with the failure as its brief.`,
        ].join("\n"),
      );
      return { ...pr, branch };
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      await git.removeWorktree(worktree).catch(() => {});
    }
  }

  /** The culprit is blocked, its stop comment holding the failure and the revert. */
  private async block(project: Project, card: Card, job: Job): Promise<void> {
    const breaks = Number(this.d.kvGet(breaksKey(project.slug, card.id)) ?? "0") + 1;
    this.d.kvSet(breaksKey(project.slug, card.id), String(breaks));
    const rerun = breaks < MAX_BROKEN_RELEASES;
    const why = failureText(job);
    this.d.recordStop(project, card, why, rerun);
    await this.d.setCardStatus(project, card, "blocked");
    const next = rerun
      ? "Once the revert merges, boros runs this card again from the new main, with this failure as its brief."
      : `It broke ${breaks} releases: boros does not run it again automatically. The digest lists it.`;
    await this.d.backend
      .comment(project, card, `${stopComment(BROKE_SELF_UPDATE, why, null)}\n\n${next}`)
      .catch((e: unknown) => this.d.warn(`the stop comment of ${card.id}: ${String(e)}`));
  }

  /** Merge the revert through the merge lock once CI is green; then the card runs again. */
  private async mergeRevert(
    own: { project: Project; repo: Project["repos"][number] },
    job: Job,
  ): Promise<void> {
    const { culprit, pr, release } = job;
    if (!culprit || !pr) return;
    const project = own.project;
    const card = (await this.d.cards(project)).find((c) => c.id === culprit.id);
    if (!card) return;
    const git = new Git(own.repo.path);
    const remote = (await git.tryRun("remote", "get-url", "origin")).ok;
    const outcome = await this.d.mergeLock(async () => {
      if (remote && !(await this.onMain(git, project.slug, pr.branch))) return "conflict" as const;
      // Only green (or absent) CI merges: a cancelled run proved nothing.
      const checks = await this.d.waitForChecks(project, card, pr.branch);
      if (checks !== "success" && checks !== "none") return "ci_failed" as const;
      await this.d.backend.merge(project, card, pr.number, revertTitle(culprit));
      return "merged" as const;
    });
    const what = brokeText(release);
    if (outcome !== "merged") {
      const why = outcome === "conflict" ? "it conflicts with main" : "its CI failed";
      await this.d.backend
        .comment(
          project,
          card,
          `### The revert did not merge\n\nThe revert ${pr.url} did not merge: ${why}. The change stays on main.`,
        )
        .catch((e: unknown) => this.d.warn(`the revert comment of ${card.id}: ${String(e)}`));
      this.end(job, {
        card: card.id,
        title: `${headline(release)}: the revert of ${card.id} did not merge`,
        body: `${what}. The revert of ${card.id} (${pr.url}) did not merge: ${why}. Its change stays on main: it needs a fix.`,
      });
      return;
    }
    const breaks = Number(this.d.kvGet(breaksKey(project.slug, card.id)) ?? "1");
    const rerun = breaks < MAX_BROKEN_RELEASES;
    if (rerun) await this.d.rerun(project, card, retryBrief(job));
    this.end(job, {
      card: card.id,
      title: `${headline(release)} and reverted ${card.id}`,
      body: rerun
        ? `${card.id} will run again from main, with the failure as its brief. ${what}; revert ${pr.url}.`
        : `${card.id} broke ${breaks} releases: it is not run again automatically. ${what}; revert ${pr.url}.`,
    });
  }

  /** Bring the revert branch onto the newest main (fetched): false when it conflicts. */
  private async onMain(git: Git, slug: string, branch: string): Promise<boolean> {
    const main = await git.defaultBranch();
    await git.tryRun("fetch", "origin");
    const worktree = join(this.d.worktreesDir, slug, `revert-merge-${branch.replace(/[^A-Za-z0-9-]/g, "-")}`);
    try {
      await git.run("worktree", "add", "--force", "-B", branch, worktree, `origin/${branch}`);
      const wt = new Git(worktree);
      if (!(await wt.rebase(`origin/${main}`))) return false;
      await wt.run("push", "--force-with-lease", "origin", branch);
      return true;
    } finally {
      await git.removeWorktree(worktree).catch(() => {});
    }
  }
}

function parseJob(raw: string): Job | null {
  try {
    const parsed = Job.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // Written by this module only: an unreadable job is one that cannot be resumed.
    return null;
  }
}

/** `Revert "<subject>"`: git's own form, which no later scan takes for a card's merge. */
function revertTitle(culprit: MergedCard): string {
  return `Revert "${culprit.subject.replace(/"/g, "'")}"`;
}

/** What boros did with the broken release: rolled it back, or refused it. */
function headline(release: BrokenRelease): string {
  return `boros ${release.kind === "rolled_back" ? "rolled back" : "refused"} ${release.name}`;
}

/** What broke, in one sentence. */
export function brokeText(release: BrokenRelease): string {
  return release.kind === "rolled_back"
    ? `boros rolled back ${release.name}: ${release.step}`
    : `${release.name} failed its load check: ${release.step}`;
}

function failureText(job: Job): string {
  const { release, culprit, pr } = job;
  return [
    `${culprit?.id ?? "This card"} is the only card merged between ${release.from.slice(0, 7)}, the release that ran before, and ${release.name}, which broke boros's self-update.`,
    "",
    `**Failing step:** ${release.step}`,
    "",
    "**Load check output:**",
    "",
    "```",
    release.log.slice(-LOG_CHARS).trim() || "(no output)",
    "```",
    "",
    `**Revert:** ${pr?.url ?? "none"}`,
  ].join("\n");
}

function retryBrief(job: Job): string {
  return [
    `This card's merged change broke boros's release ${job.release.name}, which boros rolled back; its squash commit was reverted (${job.pr?.url ?? "the revert"}). Implement the card again from the new main, finding and avoiding why the release failed.`,
    "",
    failureText(job),
  ].join("\n");
}
