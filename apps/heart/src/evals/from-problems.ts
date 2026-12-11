import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { type Card, Project, type Settings } from "@boros/shared";
import YAML from "yaml";
import { z } from "zod";
import { isIncidentCard } from "../ci/incident";
import type { Db } from "../db/database";
import { Git } from "../git";
import { expandHome } from "../paths";
import { buildPolicy } from "../sandbox/policy";
import { maskSecrets } from "../transcripts/mask";
import type { EvalCase } from "./case";
import { buildCase, commitCases, commitsOf, ExtractError, mainHistory, openSuite, repoPath } from "./extract";
import { type ChecksRunner, SANDBOX_EXEC, sandboxedChecks, writeInside } from "./run";

/**
 * Eval cases from boros's own failures (ADR 0034): a merged card the heart filed for one of them becomes the case
 * `problem-<card>`, kept only when its tests show the failure (they fail at the base and pass at the merge).
 */

/** How the title of a card filed for a problem of the heart starts. */
export const PROBLEM_TITLE = "Heart problem in ";

export const problemCaseId = (cardId: string): string => `problem-${cardId}`;

/** Share of the suite's cases that are held out; a new problem case is held out while the share is below it. */
const HOLDOUT_SHARE = 0.3;

/**
 * Whether the heart filed this card for one of its own failures: recorded under `problem.filed.*` (the title tells it
 * apart from a card the problem only joined), or filed by the CI incident service.
 */
export function isHeartFailureCard(db: Db, card: Pick<Card, "id" | "title" | "type">): boolean {
  if (isIncidentCard(card)) return true;
  if (card.type !== "fix" || !card.title.startsWith(PROBLEM_TITLE)) return false;
  return (
    db.get("SELECT 1 FROM kv WHERE key LIKE 'problem.filed.%' AND value = ? LIMIT 1", card.id) !== undefined
  );
}

export interface ProblemCaseDeps {
  project: Project;
  settings: Settings;
  /** Root of the per-project package caches the checks may write (~/.boros/stores). */
  storesDir: string;
  /** The replay's own temporary folder: emptied before it starts (a run a restart cut short) and removed after. */
  workDir: string;
  /** Folders the checks may not read, besides the case's repository (boros's card worktrees). */
  hiddenDirs: string[];
  brainVersion: string;
  /** How the checks run; sandboxed with sandbox-exec by default. */
  checks?: ChecksRunner;
}

export type Conversion =
  | { kind: "added"; caseId: string; holdout: boolean }
  | { kind: "refused"; reason: string };

/** The conversion threw: which step it was at. */
export class ConversionError extends Error {
  constructor(
    readonly step: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "ConversionError";
  }
}

/** What the card's issue says about its conversion. */
export function conversionComment(result: Conversion): string {
  return result.kind === "added"
    ? `### Eval case\n\nAdded the eval case \`${result.caseId}\` (holdout: ${result.holdout ? "yes" : "no"}) from this merge.`
    : `### Eval case\n\nNo eval case from this merge: ${result.reason}.`;
}

/** The checks of a case with its hidden tests, in a worktree of the commit, in an attempt's sandbox. */
async function passesAt(
  deps: ProblemCaseDeps,
  c: EvalCase,
  mirror: string,
  sha: string,
  name: "base" | "merge",
): Promise<boolean> {
  const worktree = join(deps.workDir, name);
  await new Git(mirror).run("worktree", "add", "-q", "--detach", worktree, sha);
  for (const t of c.hiddenTests) writeInside(worktree, t.path, t.content);
  const tempDir = join(deps.workDir, `tmp-${name}`);
  mkdirSync(tempDir);
  mkdirSync(deps.storesDir, { recursive: true });
  const repo = expandHome(c.repo);
  const common = await new Git(repo).run("rev-parse", "--path-format=absolute", "--git-common-dir");
  const policy = buildPolicy({
    settings: deps.settings,
    // The runtime only decides the allowed domains, which Seatbelt does not filter.
    runtime: "claude",
    level: "executor",
    project: Project.shape.slug.parse(c.project),
    storesDir: realpathSync(deps.storesDir),
    workDir: realpathSync(worktree),
    readDirs: [],
    hiddenDirs: [...new Set([repo, common].flatMap((d) => [d, realpathSync(d)])), ...deps.hiddenDirs],
    allowWebSearch: false,
    tempDir,
  });
  const checks = deps.checks ?? sandboxedChecks();
  const command = c.checks ?? deps.settings.evals.checks;
  return (await checks({ cwd: worktree, command, policy })).ok;
}

/** Why the case's hidden tests do not show the failure, or null when they fail at the base and pass at the merge. */
async function replay(deps: ProblemCaseDeps, c: EvalCase, merge: string): Promise<string | null> {
  if (!deps.checks && (platform() !== "darwin" || !existsSync(SANDBOX_EXEC)))
    return `the replay needs macOS's ${SANDBOX_EXEC} to sandbox the checks`;
  rmSync(deps.workDir, { recursive: true, force: true, maxRetries: 3 });
  try {
    const mirror = join(deps.workDir, "repo.git");
    mkdirSync(mirror, { recursive: true });
    const git = new Git(mirror);
    await git.run("init", "-q", "--bare");
    await git.run("fetch", "-q", "--no-tags", expandHome(c.repo), merge);
    if (await passesAt(deps, c, mirror, c.base, "base"))
      return "its hidden tests pass at the base commit, so they do not show the failure";
    if (!(await passesAt(deps, c, mirror, merge, "merge")))
      return "its hidden tests fail at the merge commit";
    return null;
  } finally {
    rmSync(deps.workDir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * Make the case `problem-<card>` of a merged card and commit it to the eval suite, or say why not. Throws a
 * ConversionError naming the step that failed.
 */
export async function caseFromProblem(deps: ProblemCaseDeps, card: Card): Promise<Conversion> {
  let step = "reading the repository";
  try {
    const repo = repoPath(deps.project, card);
    // The merge is on the remote's default branch before this clone knows it.
    await new Git(repo).tryRun("fetch", "-q", "origin");
    const history = await mainHistory(repo);
    step = "building the case from the merge";
    const { case: built } = await buildCase(deps.project, card, history);
    let merge: string | undefined;
    for (const { sha } of commitsOf(history, card.id)) {
      const parent = await new Git(repo).tryRun("rev-parse", "--verify", "--quiet", `${sha}^`);
      if (parent.ok && parent.out === built.base) {
        merge = sha;
        break;
      }
    }
    if (!merge) throw new Error(`no merge commit of ${card.id} follows ${built.base}`);
    step = "opening the eval suite";
    const suite = await openSuite(deps.settings.evals.dir);
    const id = problemCaseId(card.id);
    const exists: Conversion = {
      kind: "refused",
      reason: `the case ${id} already exists in the eval suite`,
    };
    if (suite.cases.some((c) => c.id === id)) return exists;
    // The task text carries the heart's recorded error: nothing secret reaches the case.
    const made: EvalCase = {
      ...built,
      id,
      title: maskSecrets(built.title),
      description: maskSecrets(built.description),
      acceptance: built.acceptance.map(maskSecrets),
      smoke: false,
    };
    step = "replaying the case";
    const reason = await replay(deps, made, merge);
    if (reason) return { kind: "refused", reason };
    step = "committing the case";
    // Read again: the replay takes minutes, and the suite may have changed meanwhile.
    const { cases } = await openSuite(deps.settings.evals.dir);
    if (cases.some((c) => c.id === id)) return exists;
    const held = cases.filter((c) => c.holdout).length;
    const holdout = cases.length === 0 || held < HOLDOUT_SHARE * cases.length;
    await commitCases(
      suite.dir,
      [{ ...made, holdout }],
      `test: add eval case ${id} (card ${card.id}, repo ${merge}, brain ${deps.brainVersion})`,
    );
    return { kind: "added", caseId: id, holdout };
  } catch (e) {
    if (e instanceof ExtractError) return { kind: "refused", reason: e.reason };
    throw new ConversionError(step, e);
  }
}

/** What a case draft comes from; the link is where the user or a later card reads it. */
const DraftInput = z.object({
  project: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "a project slug"),
  title: z.string().trim().min(1),
  description: z.string().default(""),
  acceptance: z.array(z.string().trim().min(1)).default([]),
  source: z.object({
    kind: z.enum(["postmortem", "operator-miss", "user-correction"]),
    link: z.url({ protocol: /^https?$/ }),
  }),
});
export type DraftInput = z.input<typeof DraftInput>;

/**
 * Write a case draft of a postmortem, an operator miss or a user correction to `drafts/` of the eval suite and commit
 * it; returns its path. A draft is never run: it has no base commit and no hidden tests until a merge gives it them.
 */
export async function draftCase(evalsDir: string, input: unknown): Promise<string> {
  const draft = DraftInput.parse(input);
  const suite = await openSuite(evalsDir);
  const hash = createHash("sha1").update(draft.source.link).digest("hex").slice(0, 12);
  const name = `${draft.source.kind}-${hash}`;
  const path = join(suite.dir, "drafts", `${name}.yaml`);
  if (existsSync(path)) throw new Error(`${draft.source.link} already has a draft: ${path}`);
  mkdirSync(join(suite.dir, "drafts"), { recursive: true });
  writeFileSync(
    path,
    YAML.stringify({
      ...draft,
      title: maskSecrets(draft.title),
      description: maskSecrets(draft.description),
      acceptance: draft.acceptance.map(maskSecrets),
    }),
  );
  const git = new Git(suite.dir);
  const relative = join("drafts", `${name}.yaml`);
  try {
    await git.run("add", "-f", "--", relative);
    await git.run(
      "-c",
      "user.name=boros",
      "-c",
      "user.email=boros@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      `test: draft an eval case of a ${draft.source.kind} (${name})`,
      "--",
      relative,
    );
  } catch (e) {
    await git.tryRun("reset", "-q", "--", relative);
    rmSync(path, { force: true });
    throw e;
  }
  return path;
}
