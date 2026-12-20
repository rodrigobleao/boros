import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import {
  type Card,
  type CardStatus,
  type CreateSpecHeadAction,
  closesCardIssue,
  type EventName,
  NO_TOKEN_BUDGET,
  type Project,
  type RepositorySpec,
  type Settings,
} from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import type { CardIds } from "../db/card-ids";
import type { Db } from "../db/database";
import { Git } from "../git";
import { effectiveRisk } from "../scheduler/risk";
import { parseScope } from "../scheduler/scope";
import type { CardDraft, SpecError } from "../specs/reader";
import { numberAfter, type SpecFile, writeSpec } from "../specs/writer";
import type { CardRunner } from "./runner";

type Repo = Project["repos"][number];

export interface SpecDocsDeps {
  cardIds: CardIds;
  db: Db;
  backend: CardsBackend;
  runner: Pick<CardRunner, "review" | "waitForChecks">;
  worktreesDir: string;
  cards: (project: Project) => Promise<Card[]>;
  setCardStatus: (project: Project, card: Card, status: CardStatus) => Promise<void>;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  mergeLock: <T>(fn: () => Promise<T>) => Promise<T>;
  merged: (project: Project) => void;
  now: () => Date;
  /** The scope settings: the project's own protected patterns make a card high risk. */
  scope: () => Settings["scope"];
  /** The configured default card budget (`cards.defaultTokenBudget`): a heart-made card gets it like any other card. */
  defaultTokenBudget: () => number;
  problem: (e: unknown, where: string) => void;
}

/** How a spec's docs pull request ended. */
export interface SpecDocsResult {
  card: string;
  dir: string;
  outcome: "merged" | "review_changes" | "ci_failed" | "conflict";
  pr: string;
}

/** One repository's spec: its docs card, its phase cards and the run that merges its docs pull request. */
export interface CreatedSpec {
  repo: string;
  dir: string;
  docs: Card;
  phases: Card[];
  run: Promise<SpecDocsResult>;
}

/** The spec of each repository a create_spec names, checked by the reader. */
interface CheckedSpec {
  repo: Repo;
  spec: RepositorySpec;
}

/** The area of the ids the heart gives a spec's cards before GitHub gives them their issue's. */
const AREA = "SPEC-?";

/** `file:line: message` for a reader error; a payload error (line 0) has no line. */
const errorLine = (e: SpecError): string =>
  e.line > 0 ? `${e.file}:${e.line}: ${e.message}` : `${e.file}: ${e.message}`;

/**
 * Writing a head's specs (ADR 0036): each repository's spec is checked with the reader that turns specs into cards,
 * committed to `specs/<NNN>-<name>/` on a branch of its own and merged through a docs pull request, recorded as a
 * `SPEC-N` card: one review and green CI gate the merge, and nobody taps (ADR 0026). One card per phase of its
 * tasks.md is created at once; each depends on the docs card, so none starts before the spec is on the default branch.
 */
export class SpecDocsService {
  private running = 0;
  /** Spec numbers taken by docs pull requests not merged yet, by `project/repo`. */
  private readonly reserved = new Map<string, Set<number>>();

  constructor(private readonly d: SpecDocsDeps) {}

  isActive(): boolean {
    return this.running > 0;
  }

  /**
   * Checks every spec of the action with the reader before anything is written; throws with every problem found
   * (the reader's errors by file and line), so a refused action changes nothing.
   */
  validate(project: Project, action: CreateSpecHeadAction): CheckedSpec[] {
    const problems: string[] = [];
    const checked: CheckedSpec[] = [];
    for (const spec of action.specs) {
      const repo = this.repoOf(project, spec.repo);
      if (typeof repo === "string") {
        problems.push(repo);
        continue;
      }
      const writing = writeSpec(repo.path, { ...spec, action: "create_spec" }, this.d.now());
      if (writing.ok) checked.push({ repo, spec });
      else
        problems.push(
          `the spec for ${repo.name} is invalid:\n${writing.errors.map((e) => `- ${errorLine(e)}`).join("\n")}`,
        );
    }
    if (problems.length > 0) throw new Error(`create_spec wrote nothing: ${problems.join("\n")}`);
    return checked;
  }

  /**
   * Creates, for each repository's spec, its docs card and one card per phase, then merges its docs pull request in
   * the background (`run`). Every spec is checked first: an invalid one refuses the whole action.
   */
  async create(project: Project, action: CreateSpecHeadAction): Promise<CreatedSpec[]> {
    const checked = this.validate(project, action);
    const created: CreatedSpec[] = [];
    for (const { repo, spec } of checked) {
      try {
        created.push(await this.createOne(project, repo, spec, action));
      } catch (e) {
        const before =
          created.length > 0
            ? ` Created before the failure: ${created.map((c) => `${c.dir} in ${c.repo}`).join(", ")}.`
            : "";
        throw new Error(
          `writing the spec for ${repo.name}: ${e instanceof Error ? e.message : String(e)}.${before}`,
          {
            cause: e,
          },
        );
      }
    }
    return created;
  }

  private repoOf(project: Project, name: string | undefined): Repo | string {
    if (name === undefined) {
      const [only, ...more] = project.repos;
      if (!only || more.length > 0)
        return `${project.slug} has ${project.repos.length} repositories: name the spec's repo (${project.repos.map((r) => r.name).join(", ")})`;
      return only;
    }
    return project.repos.find((r) => r.name === name) ?? `${project.slug} has no repository ${name}`;
  }

  private async createOne(
    project: Project,
    repo: Repo,
    spec: RepositorySpec,
    action: CreateSpecHeadAction,
  ): Promise<CreatedSpec> {
    const git = new Git(repo.path);
    const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
    if (hasRemote) await git.tryRun("fetch", "origin");
    const defaultBranch = await git.defaultBranch();
    const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
    // The next number on the default branch, past those of docs pull requests still open.
    const listed = await git.tryRun("ls-tree", "-d", "--name-only", base, "specs/");
    const folders = listed.ok ? listed.out.split("\n").map((l) => posix.basename(l.trim())) : [];
    const key = `${project.slug}/${repo.name}`;
    const taken = this.reserved.get(key) ?? new Set<number>();
    const number = numberAfter(folders, [...taken]);
    const writing = writeSpec(repo.path, { ...spec, action: "create_spec" }, this.d.now(), number);
    if (!writing.ok) throw new Error(writing.errors.map(errorLine).join("; "));
    taken.add(Number(number));
    this.reserved.set(key, taken);
    const release = (): void => {
      taken.delete(Number(number));
    };

    let docs: Card;
    let phases: Card[];
    try {
      docs = await this.createDocsCard(project, repo, spec, writing.dir);
      phases = await this.createPhaseCards(project, repo, spec, action, writing.dir, writing.drafts, docs);
    } catch (e) {
      release();
      throw e;
    }
    const branch = `docs/${docs.id.replace(/[^\w.-]/g, "-")}-spec-${spec.name}`;
    // A fang that retries the docs card (after a restart or a block) continues on this branch.
    this.d.db.kvSet(`branch:${project.slug}/${docs.id}`, branch);
    const run = this.publish(project, repo, docs, writing.dir, writing.files, {
      git,
      hasRemote,
      defaultBranch,
      base,
      branch,
    }).finally(release);
    return { repo: repo.name, dir: writing.dir, docs, phases, run };
  }

  private async newIds(project: Project, count: number): Promise<string[]> {
    const existing = (await this.d.cards(project)).map((c) => c.id);
    return this.d.cardIds.assign(
      project.slug,
      existing,
      Array.from({ length: count }, () => AREA),
    );
  }

  private async createDocsCard(
    project: Project,
    repo: Repo,
    spec: RepositorySpec,
    dir: string,
  ): Promise<Card> {
    const [id = ""] = await this.newIds(project, 1);
    const draft: Card = {
      id,
      title: `Write the spec ${dir}`,
      project: project.slug,
      repo: repo.name,
      type: "docs",
      risk: "low",
      status: "in_progress",
      version: "specs",
      priorityCritical: false,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: [`${dir}/**`],
      tokenBudget: this.d.defaultTokenBudget(),
      acceptance: [`The spec "${spec.title}" is merged into ${dir} on the default branch.`, "CI is green."],
      description: `The heart wrote the spec "${spec.title}" from a head's create_spec into \`${dir}\` and merges it through a docs pull request (ADR 0036). The cards of its phases wait for this one. On a retry, fix what the review or CI found in the spec's files on this card's branch.`,
      references: [],
      createdAt: this.d.now().toISOString(),
    };
    try {
      return await this.d.backend.createCard(project, {
        ...draft,
        risk: effectiveRisk(draft, project.slug, { scope: this.d.scope() }),
      });
    } catch (e) {
      this.d.cardIds.release(project.slug, [id]);
      throw e;
    }
  }

  /**
   * One card per phase, each after the phases it depends on, so its dependencies name cards that exist. Each also
   * depends on the docs card: no phase starts before its spec is merged.
   */
  private async createPhaseCards(
    project: Project,
    repo: Repo,
    spec: RepositorySpec,
    action: CreateSpecHeadAction,
    dir: string,
    drafts: CardDraft[],
    docs: Card,
  ): Promise<Card[]> {
    const ordered = dependencyOrder(drafts);
    const ids = await this.newIds(project, ordered.length);
    const byPhase = new Map<string, string>();
    const created: Card[] = [];
    for (const [i, draft] of ordered.entries()) {
      const id = ids[i] ?? "";
      const card: Card = {
        id,
        title: `${spec.title}: ${draft.title}`,
        project: project.slug,
        repo: repo.name,
        type: action.type,
        risk: action.risk,
        status: "ready",
        version: action.version,
        priority: "normal",
        rank: null,
        priorityCritical: false,
        skills: draft.skills,
        dependsOn: [docs.id, ...draft.dependsOn.map((phase) => byPhase.get(phase) ?? phase)],
        consumes: [],
        produces: [],
        writeScope: draft.writeScope,
        tokenBudget: NO_TOKEN_BUDGET,
        // Setup, Foundational and Polish have no story to take scenarios from (ADR 0036).
        acceptance:
          draft.acceptance.length > 0
            ? draft.acceptance
            : [`The tasks of phase ${draft.phase} in ${dir}/tasks.md are done.`],
        description: `Phase ${draft.phase} of the spec "${spec.title}" in \`${dir}\`.`,
        references: draft.references,
        spec: { dir, phase: draft.phase },
        createdAt: this.d.now().toISOString(),
      };
      const saved = await this.d.backend
        .createCard(project, { ...card, risk: effectiveRisk(card, project.slug, { scope: this.d.scope() }) })
        .catch((e: unknown) => {
          // The failed card may have left an issue behind, so its id stays reserved; the rest are free.
          this.d.cardIds.release(project.slug, ids.slice(i + 1));
          const before =
            created.length > 0
              ? ` Created before the failure: ${[docs, ...created].map((c) => c.id).join(", ")}.`
              : ` Created before the failure: ${docs.id}.`;
          throw new Error(
            `creating phase ${draft.phase}: ${e instanceof Error ? e.message : String(e)}.${before}`,
            {
              cause: e,
            },
          );
        });
      byPhase.set(draft.phase, saved.id);
      created.push(saved);
    }
    return created;
  }

  /** Commits the spec on its branch, opens its docs pull request, has it reviewed, and merges it on green CI. */
  private async publish(
    project: Project,
    repo: Repo,
    card: Card,
    dir: string,
    files: SpecFile[],
    at: { git: Git; hasRemote: boolean; defaultBranch: string; base: string; branch: string },
  ): Promise<SpecDocsResult> {
    const { git, hasRemote, defaultBranch, base, branch } = at;
    this.running++;
    const worktree = join(this.d.worktreesDir, project.slug, card.id);
    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(card.writeScope.map((w) => parseScope(w, repo.name))),
      this.d.now().toISOString(),
    );
    try {
      await git.addWorktree(worktree, branch, base);
      for (const file of files) {
        const path = join(worktree, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.content);
      }
      const wt = new Git(worktree);
      const title = `docs(${card.id}): add the spec ${dir}`;
      await wt.commitAll(title);
      if (hasRemote) await wt.push(branch);
      const closes = closesCardIssue(project, card);
      const pr = await this.d.backend.openPullRequest(
        project,
        card,
        branch,
        defaultBranch,
        title,
        [
          ...(closes ? [closes, ""] : []),
          `The spec in \`${dir}\` (Spec Kit format, ADR 0036), written by the heart from the head's request. The cards of its phases start once it is merged.`,
          "",
          ...files.map((f) => `- \`${f.path}\``),
        ].join("\n"),
      );
      const result = (outcome: SpecDocsResult["outcome"]): SpecDocsResult => ({
        card: card.id,
        dir,
        outcome,
        pr: pr.url,
      });
      await this.d.setCardStatus(project, card, "review");
      const brief = `# ${card.id} ${card.title}\n\nThe heart wrote this spec in the Spec Kit format from a request agreed in the project's chat; its phases become cards once it merges, each writing the files its tasks name. Request changes only for what would make those cards wrong: a secret or personal data, a contradiction with the project's instructions or decisions, a task that writes outside what the request is about, or acceptance scenarios that do not say what the request asked. Wording is not a reason.`;
      const verdict = await this.d.runner.review(project, card, card.risk, worktree, base, brief);
      if (verdict.verdict !== "approve") {
        await this.d.setCardStatus(project, card, "blocked");
        await this.d.backend.comment(
          project,
          card,
          `### The review asked for changes\n\n${verdict.findings.map((f) => `- ${f}`).join("\n")}`,
        );
        return result("review_changes");
      }
      const merged = await this.d.mergeLock(async () => {
        if (hasRemote) {
          await git.tryRun("fetch", "origin");
          if (!(await wt.rebase(base))) return "conflict" as const;
          await wt.run("push", "--force-with-lease", "origin", branch);
        }
        // Only green (or absent) CI merges: a cancelled run proved nothing.
        const checks = await this.d.runner.waitForChecks(project, card, branch);
        if (checks !== "success" && checks !== "none") return "ci_failed" as const;
        await this.d.backend.merge(project, card, pr.number, title);
        return "merged" as const;
      });
      if (merged !== "merged") {
        await this.d.setCardStatus(project, card, "blocked");
        await this.d.backend.comment(
          project,
          card,
          merged === "conflict" ? "### The branch conflicts with the default branch" : "### CI failed",
        );
        return result(merged);
      }
      await this.d.setCardStatus(project, card, "done");
      this.d.notify("card.finished", `${card.id} merged`, `The spec ${dir} is merged`, `/p/${project.slug}`);
      this.d.merged(project);
      return result("merged");
    } catch (e) {
      // Blocked, not left in progress: a retry continues on its branch like any card's.
      await this.d
        .setCardStatus(project, card, "blocked")
        .then(() =>
          this.d.backend.comment(
            project,
            card,
            `### The docs pull request failed\n\n${e instanceof Error ? e.message : String(e)}`,
          ),
        )
        .catch((blocking: unknown) => this.d.problem(blocking, `blocking ${card.id}`));
      throw e;
    } finally {
      this.running--;
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      await git
        .removeWorktree(worktree)
        .catch((e: unknown) => this.d.problem(e, `removing ${card.id}'s worktree`));
    }
  }
}

/** The drafts with every phase after those it depends on; tasks.md order otherwise. */
export function dependencyOrder(drafts: CardDraft[]): CardDraft[] {
  const phases = new Set(drafts.map((d) => d.phase));
  const placed = new Set<string>();
  const out: CardDraft[] = [];
  let left = [...drafts];
  while (left.length > 0) {
    const ready = left.filter((d) => d.dependsOn.every((p) => placed.has(p) || !phases.has(p)));
    // A cycle cannot come from the reader; were there one, the rest keep tasks.md order.
    const next = ready.length > 0 ? ready : left;
    for (const d of next) {
      placed.add(d.phase);
      out.push(d);
    }
    left = left.filter((d) => !next.includes(d));
  }
  return out;
}
