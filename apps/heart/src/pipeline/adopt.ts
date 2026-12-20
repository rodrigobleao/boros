import { join } from "node:path";
import {
  type Card,
  type CardStatus,
  closesCardIssue,
  type EventName,
  type Project,
  pullRequestTitle,
  type Settings,
} from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import type { CardIds } from "../db/card-ids";
import type { Db } from "../db/database";
import { Git } from "../git";
import { loadPrey } from "../prey/prey";
import { worktreeFolder } from "../provisioning/worktrees";
import { effectiveRisk } from "../scheduler/risk";
import { parseScope } from "../scheduler/scope";
import type { CardRunner } from "./runner";
import { applyWrite, prepareWrite } from "./write-request";

export interface AdoptResult {
  card: string | null;
  outcome: "merged" | "nothing_to_adopt" | "review_changes" | "ci_failed" | "conflict";
  adopted: string[];
  /** Items left out, with why (already adopted, local changes, …). */
  skipped: string[];
  pr: string | null;
}

export interface AdoptDeps {
  cardIds: CardIds;
  db: Db;
  backend: CardsBackend;
  runner: CardRunner;
  worktreesDir: string;
  preyDir: string;
  cards: (project: Project) => Promise<Card[]>;
  setCardStatus: (project: Project, card: Card, status: CardStatus) => Promise<void>;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  mergeLock: <T>(fn: () => Promise<T>) => Promise<T>;
  recordMerge: (project: Project, card: Card, repoPath: string) => void;
  merged: (project: Project) => void;
  now: () => Date;
  /** The scope settings: the project's own protected patterns make a card high risk. */
  scope: () => Settings["scope"];
  /** The configured default card budget (`cards.defaultTokenBudget`): a heart-made card gets it like any other card. */
  defaultTokenBudget: () => number;
}

/**
 * Adopting prey items without agents (ADR 0016): the heart copies each item's files, identical to the prey's
 * current version, into one branch and one pull request, recorded as an `ADOPT-N` card. One review and green CI
 * gate the merge, as for every change. A file the project changed since it adopted it is never overwritten: that
 * item is left out and needs a card.
 */
export class AdoptService {
  private running = 0;

  constructor(private readonly d: AdoptDeps) {}

  isActive(): boolean {
    return this.running > 0;
  }

  /** Checks the request before anything is created: every item exists at its current version and has files. */
  validate(
    project: Project,
    repoName: string | undefined,
    tags: string[],
  ): { repo: Project["repos"][number]; files: string[] } {
    const repo = repoName ? project.repos.find((r) => r.name === repoName) : project.repos[0];
    if (!repo) throw new Error(`${project.slug} has no repository ${repoName ?? ""}`.trim());
    const prey = loadPrey(this.d.preyDir).items;
    const problems: string[] = [];
    const files: string[] = [];
    for (const tag of tags) {
      const [name, version] = tag.split("@");
      const item = prey.find((i) => i.name === name);
      if (!item) problems.push(`the prey has no item "${name}"`);
      else if (item.version !== version)
        problems.push(`${name} is at ${item.version} in the prey, not ${version}`);
      else if (item.files.length === 0) problems.push(`${name} has no files to copy (a recipe needs a card)`);
      else files.push(...item.files);
    }
    if (problems.length > 0) throw new Error(problems.join("; "));
    return { repo, files: [...new Set(files)] };
  }

  async adopt(project: Project, repoName: string | undefined, tags: string[]): Promise<AdoptResult> {
    const { repo, files } = this.validate(project, repoName, tags);
    const existing = (await this.d.cards(project)).map((c) => c.id);
    const [id = ""] = this.d.cardIds.assign(project.slug, existing, ["ADOPT-?"]);
    const draft: Card = {
      id,
      title: `Adopt ${tags.join(", ")} from the boros prey`,
      project: project.slug,
      repo: repo.name,
      type: "chore",
      risk: "low",
      status: "in_progress",
      version: "prey",
      priorityCritical: false,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: files,
      tokenBudget: this.d.defaultTokenBudget(),
      acceptance: ["The files are identical to the prey's current version.", "CI is green."],
      references: [],
      createdAt: this.d.now().toISOString(),
    };
    if (effectiveRisk(draft, project.slug, { scope: this.d.scope() }) === "high") {
      this.d.cardIds.release(project.slug, [id]);
      throw new Error("these files are high risk in this project: adopt them with a card");
    }
    const card = await this.d.backend.createCard(project, draft);

    this.running++;
    const git = new Git(repo.path);
    const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(files.map((f) => parseScope(f, repo.name))),
      this.d.now().toISOString(),
    );
    try {
      const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
      if (hasRemote) await git.tryRun("fetch", "origin");
      const defaultBranch = await git.defaultBranch();
      const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
      const branch = `chore/${card.id}-prey`;
      await git.addWorktree(worktree, branch, base);

      const adopted: string[] = [];
      const skipped: string[] = [];
      for (const tag of tags) {
        const prepared = await prepareWrite({
          ask: { prey: tag },
          project: project.slug,
          card,
          worktree,
          preyDir: this.d.preyDir,
          protectedOnly: false,
        });
        if (prepared.outcome === "rejected") skipped.push(`${tag}: ${prepared.reason}`);
        else if (prepared.outcome === "conflict")
          skipped.push(
            `${tag}: the project changed ${prepared.paths.join(", ")} since adopting it; this needs a card`,
          );
        else {
          await applyWrite(worktree, prepared, `chore(${card.id}): copy ${tag} from the prey`);
          adopted.push(tag);
        }
      }
      const result = (outcome: AdoptResult["outcome"], pr: string | null = null): AdoptResult => ({
        card: card.id,
        outcome,
        adopted,
        skipped,
        pr,
      });
      if (adopted.length === 0) {
        await this.d.setCardStatus(project, card, "cancelled");
        await this.d.backend.comment(
          project,
          card,
          `### Nothing to adopt\n\n${skipped.map((s) => `- ${s}`).join("\n")}`,
        );
        return result("nothing_to_adopt");
      }

      const wt = new Git(worktree);
      if (hasRemote) await wt.push(branch);
      const summary = `adopt ${adopted.join(", ")} from the boros prey`;
      // The squash commit keeps the card's id in its subject: merged cards are found by `(<ID>):` (ADR 0035).
      const title = `chore(${card.id}): ${summary}`;
      const closes = closesCardIssue(project, card);
      const pr = await this.d.backend.openPullRequest(
        project,
        card,
        branch,
        defaultBranch,
        pullRequestTitle({ type: "chore", title: summary }),
        [
          ...(closes ? [closes, ""] : []),
          "Files copied by the heart, identical to the prey's current versions (ADR 0016).",
          "",
          ...adopted.map((t) => `- ${t}`),
          ...(skipped.length > 0 ? ["", "Left out:", ...skipped.map((s) => `- ${s}`)] : []),
        ].join("\n"),
      );
      await this.d.setCardStatus(project, card, "review");
      const brief = `# ${card.id} ${card.title}\n\nThe heart copied these prey items, unchanged, into the project: ${adopted.join(", ")}. Check that they fit the project's existing instructions and do not contradict them; the files themselves were reviewed in the prey.`;
      const verdict = await this.d.runner.review(project, card, card.risk, worktree, base, brief);
      if (verdict.verdict !== "approve") {
        await this.d.setCardStatus(project, card, "blocked");
        await this.d.backend.comment(
          project,
          card,
          `### The review asked for changes\n\n${verdict.findings.map((f) => `- ${f}`).join("\n")}\n\nAdapting the items needs a card.`,
        );
        return result("review_changes", pr.url);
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
        return result(merged, pr.url);
      }
      await this.d.setCardStatus(project, card, "done");
      this.d.recordMerge(project, card, worktree);
      this.d.notify(
        "card.finished",
        `${card.id} merged`,
        `Adopted ${adopted.join(", ")}`,
        `/p/${project.slug}`,
      );
      this.d.merged(project);
      return result("merged", pr.url);
    } finally {
      this.running--;
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      await git.removeWorktree(worktree).catch(() => {});
    }
  }
}
