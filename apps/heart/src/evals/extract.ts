import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { execa } from "execa";
import picomatch from "picomatch";
import YAML from "yaml";
import type { CardsBackend } from "../core/backend";
import { Git } from "../git";
import { expandHome } from "../paths";
import { CASE_FILE, casesIn, EvalCase, loadCases } from "./case";
import { ensureEvalsDir } from "./repo";

/** Eval cases made from merged cards (ADR 0034): the squash commit gives the base, the hidden tests and the files. */

export interface CaseSource {
  project: Project;
  backend: CardsBackend;
  /** The setting evals.dir (`~` allowed). */
  evalsDir: string;
}

/** Why a card cannot become a case. */
export class ExtractError extends Error {
  constructor(
    readonly card: string,
    readonly reason: string,
  ) {
    super(`cannot extract ${card}: ${reason}`);
    this.name = "ExtractError";
  }
}

const TEST_FILES = picomatch(
  [
    "**/*.{test,spec,e2e}.*",
    "**/{test,tests,Tests,__tests__,__snapshots__}/**",
    "**/*_{test,spec}.{go,py,rb,exs,dart,c,cc,cpp,rs}",
    "**/test_*.py",
    "**/*{Test,Tests,Spec}.{java,kt,swift,cs,scala,php}",
  ],
  { dot: true, ignore: "**/*.md" },
);
/** Data a test reads: kept as hidden tests, but not a test by itself. */
const SUPPORT_FILES = picomatch("**/{fixtures,__snapshots__}/**", { dot: true });

export function isTestFile(path: string): boolean {
  return TEST_FILES(path);
}

export interface Commit {
  sha: string;
  subject: string;
}

/** The commits of the repository's default branch (the fetched remote's and the local one), newest first. */
export async function mainHistory(repo: string): Promise<Commit[]> {
  const git = new Git(repo);
  const branch = await git.defaultBranch();
  const refs: string[] = [];
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`])
    if ((await git.tryRun("rev-parse", "--verify", "--quiet", ref)).ok) refs.push(ref);
  const out = await git.run(
    "log",
    "--date-order",
    "--format=%H %s",
    ...(refs.length ? refs : ["HEAD"]),
    "--",
  );
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => ({ sha: l.slice(0, 40), subject: l.slice(41) }));
}

/**
 * Cases and their merge commits are named by `AREA-N` card ids, which only cards made before ADR 0035 have (as an
 * alias): such a card is looked at under that id. A newer card keeps its `repo#N` id and makes no case.
 */
export function byOldId(card: Card): Card {
  return card.alias ? { ...card, id: card.alias } : card;
}

/** The card's commits on the default branch (`type(ID): …`), newest first. A revert does not match. */
export function commitsOf(history: Commit[], cardId: string): Commit[] {
  const subject = new RegExp(`^[a-z]+\\(${cardId}\\)!?:`);
  return history.filter((c) => subject.test(c.subject));
}

interface Change {
  path: string;
  mode: string;
  deleted: boolean;
}

async function changesOf(repo: string, sha: string): Promise<Change[]> {
  const out = await new Git(repo).run("diff-tree", "-r", "-z", "--no-renames", `${sha}^`, sha);
  const parts = out.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode = "", , , status] = (parts[i] ?? "").split(" ");
    changes.push({ path: parts[i + 1] ?? "", mode, deleted: status === "D" });
  }
  return changes;
}

/** A file's exact content at a commit; null when it does not exist there. */
async function blob(repo: string, rev: string, path: string): Promise<Uint8Array | null> {
  const r = await execa("git", ["cat-file", "blob", `${rev}:${path}`], {
    cwd: repo,
    reject: false,
    encoding: "buffer",
    stripFinalNewline: false,
  });
  return r.exitCode === 0 ? r.stdout : null;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/** Shorter lines (a brace, a common import) say nothing about a test. */
const QUOTE_LENGTH = 24;

/** Whether the task text quotes a line the merge added to a hidden test. */
function quotes(taskText: string, added: string[]): boolean {
  const task = squash(taskText);
  return added.some((line) => line.length >= QUOTE_LENGTH && task.includes(line));
}

/** A path as a glob that matches only itself. */
function literal(path: string): string {
  return path.replace(/[*?[\]{}()|]|^!/g, "\\$&");
}

export interface Candidate {
  case: EvalCase;
  /** The merge added lines to at least one test (not only removed some). */
  addsTests: boolean;
}

/** The case a merged card would make. Reads only; throws ExtractError when the card cannot make one. */
export async function buildCase(project: Project, card: Card, history: Commit[]): Promise<Candidate> {
  const refuse = (reason: string): never => {
    throw new ExtractError(card.id, reason);
  };
  if (card.status !== "done") refuse(`the card is not done (${card.status}), so it is not merged`);
  const repo = repoPath(project, card);
  const commits = commitsOf(history, card.id);
  if (commits.length === 0) refuse("no merge commit of this card is on the default branch");

  // A card may have later commits (a docs fix): its merge is the newest one that changed a test.
  let merge: { sha: string; changes: Change[]; tests: Change[] } | null = null;
  for (const { sha } of commits) {
    if (!(await new Git(repo).tryRun("rev-parse", "--verify", "--quiet", `${sha}^`)).ok) continue;
    const changes = await changesOf(repo, sha);
    const tests = changes.filter((c) => !c.deleted && c.mode.startsWith("100") && isTestFile(c.path));
    if (tests.some((t) => !SUPPORT_FILES(t.path))) {
      merge = { sha, changes, tests };
      break;
    }
  }
  if (!merge) return refuse(`its merge changed no test file`);

  const base = await new Git(repo).run("rev-parse", `${merge.sha}^`);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const hiddenTests: EvalCase["hiddenTests"] = [];
  const added: string[] = [];
  let addsTests = false;
  for (const { path } of merge.tests) {
    const bytes = await blob(repo, merge.sha, path);
    if (!bytes) return refuse(`cannot read ${path} at ${merge.sha}`);
    let content: string;
    try {
      content = decoder.decode(bytes);
    } catch {
      return refuse(`hidden test ${path} is not a text file`);
    }
    if (content.includes("\0")) refuse(`hidden test ${path} is not a text file`);
    hiddenTests.push({ path, content });
    const before = await blob(repo, base, path);
    const old = new Set((before ? new TextDecoder().decode(before) : "").split("\n").map(squash));
    const lines = content
      .split("\n")
      .map(squash)
      .filter((l) => l !== "" && !old.has(l));
    added.push(...lines);
    if (lines.length > 0 && !SUPPORT_FILES(path)) addsTests = true;
  }

  const description = card.description?.trim() ?? "";
  if (quotes([card.title, description, ...card.acceptance].join("\n"), added))
    refuse("its task text quotes a hidden test");

  const parsed = EvalCase.safeParse({
    id: card.id,
    project: project.slug,
    repo,
    base,
    title: card.title,
    description,
    acceptance: card.acceptance,
    hiddenTests,
    expectedFiles: merge.changes.map((c) => literal(c.path)),
    ...(card.writeScope.length > 0 ? { writeScope: card.writeScope } : {}),
    risk: card.risk,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return refuse(`${issue?.path.join(".")}: ${issue?.message}`);
  }
  return { case: parsed.data, addsTests };
}

export function repoPath(project: Project, card: Card): string {
  const repo = project.repos.find((r) => r.name === card.repo);
  if (!repo) throw new ExtractError(card.id, `the card targets the unknown repository "${card.repo}"`);
  const path = expandHome(repo.path);
  if (!existsSync(path)) throw new ExtractError(card.id, `its repository ${path} does not exist`);
  return path;
}

/** The suite's repository and the cases it holds. Fails when the folder is not a git repository of its own. */
export async function openSuite(configured: string): Promise<{ dir: string; cases: EvalCase[] }> {
  const dir = await ensureEvalsDir(configured);
  const top = await new Git(dir).tryRun("rev-parse", "--show-toplevel");
  if (!top.ok || realpathSync(top.out) !== realpathSync(dir))
    throw new Error(`the eval suite ${dir} is not a git repository (setting evals.dir)`);
  return { dir, cases: loadCases(dir) };
}

/** YAML that reads back as exactly the same case: hidden tests must keep every byte. */
function toYaml(c: EvalCase): string {
  const readable = YAML.stringify(c, { lineWidth: 0 });
  const same = JSON.stringify(EvalCase.parse(YAML.parse(readable))) === JSON.stringify(c);
  return same ? readable : YAML.stringify(c, { lineWidth: 0, defaultStringType: "QUOTE_DOUBLE" });
}

/** Write new case folders and commit them together; on a failure none is left behind. */
export async function commitCases(dir: string, cases: EvalCase[], message: string): Promise<void> {
  const git = new Git(dir);
  const paths: string[] = [];
  try {
    for (const c of cases) {
      const folder = join(casesIn(dir), c.id);
      mkdirSync(casesIn(dir), { recursive: true });
      mkdirSync(folder);
      paths.push(join("cases", c.id));
      writeFileSync(join(folder, CASE_FILE), toYaml(c));
    }
    await git.run("add", "-f", "--", ...paths);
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
      message,
      "--",
      ...paths,
    );
  } catch (e) {
    if (paths.length > 0) await git.tryRun("reset", "-q", "--", ...paths);
    for (const p of paths) rmSync(join(dir, p), { recursive: true, force: true });
    throw e;
  }
}

/** `boros eval extract <card>`: one merged card becomes a case, committed to the eval suite. */
export async function extractCase(source: CaseSource, cardId: string): Promise<EvalCase> {
  const card = (await source.backend.listCards(source.project)).map(byOldId).find((c) => c.id === cardId);
  if (!card) throw new ExtractError(cardId, `project ${source.project.slug} has no such card`);
  const suite = await openSuite(source.evalsDir);
  const existing = suite.cases.find((c) => c.id === cardId);
  if (existing)
    throw new ExtractError(cardId, `it is already a case of the suite (project ${existing.project})`);
  const { case: made } = await buildCase(
    source.project,
    card,
    await mainHistory(repoPath(source.project, card)),
  );
  await commitCases(suite.dir, [made], `test: add eval case ${cardId}`);
  return made;
}
