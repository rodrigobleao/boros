/** Which docs of a repository mention the identifiers a change touches (BRAIN-6). */
import picomatch from "picomatch";
import { Git } from "../git";
import { LESSONS_DIR } from "../project/lesson-areas";
import { LESSONS_FILE } from "../project/lessons";
import { isAdr, isFrozenAdr } from "./adr";
import { identifiersOfDiff } from "./identifiers";

/** An identifier more docs than this mention is a word of the project, not what the change touched. */
export const MAX_DOCS_PER_IDENTIFIER = 8;

/** History and test data describe no current behaviour, and lessons are the heart's to write. */
const NEVER = picomatch(
  [LESSONS_FILE, `${LESSONS_DIR}/**`, "**/CHANGELOG*.md", "**/changelog.d/**", "**/fixtures/**"],
  {
    dot: true,
  },
);

export interface DocReference {
  path: string;
  /** The changed identifiers it mentions. */
  identifiers: string[];
}

export interface DocReferences {
  docs: DocReference[];
  /** Accepted ADRs that mention them: never edited, and superseded when the change contradicts one. */
  frozenAdrs: DocReference[];
}

/** The branch's change since it left `base`, uncommitted work and new files included. */
export async function changeSince(worktree: string, base: string): Promise<{ from: string; diff: string }> {
  const git = new Git(worktree);
  const fork = await git.tryRun("merge-base", "HEAD", base);
  const from = fork.ok ? fork.out : base;
  const tracked = await git.run("diff", "--no-color", "--no-ext-diff", "-U20", from);
  const untracked = (await git.run("ls-files", "--others", "--exclude-standard"))
    .split("\n")
    .filter((f) => f !== "");
  const added: string[] = [];
  for (const file of untracked) {
    // --no-index exits 1 when the files differ, which they always do here.
    const r = await git.tryRun("diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", file);
    added.push(r.out);
  }
  return { from, diff: [tracked, ...added].join("\n") };
}

/** The identifiers the branch's change touches. */
export async function changedIdentifiers(worktree: string, base: string): Promise<string[]> {
  return identifiersOfDiff((await changeSince(worktree, base)).diff);
}

/** The files the branch added since `base`, uncommitted ones included. */
export async function addedSince(worktree: string, base: string): Promise<string[]> {
  const git = new Git(worktree);
  const fork = await git.tryRun("merge-base", "HEAD", base);
  const tracked = await git.run("diff", "--name-only", "--diff-filter=A", fork.ok ? fork.out : base);
  const untracked = await git.run("ls-files", "--others", "--exclude-standard");
  return [...new Set([...tracked.split("\n"), ...untracked.split("\n")])].filter((f) => f !== "");
}

/** `path -> identifiers` for the docs of one tree: a commit, or the worktree when `ref` is null. */
async function grep(
  git: Git,
  ref: string | null,
  identifiers: string[],
  docPatterns: string[],
): Promise<Array<[string, string]>> {
  const r = await git.tryRun(
    "grep",
    "-I",
    "-o",
    "-w",
    "-F",
    "-z",
    "--full-name",
    ...(ref === null ? ["--untracked"] : []),
    ...identifiers.flatMap((i) => ["-e", i]),
    ...(ref === null ? [] : [ref]),
    "--",
    ...docPatterns.map((p) => `:(glob)${p}`),
  );
  // Exit 1 with nothing said means no match; anything said then is an error.
  if (!r.ok && r.out !== "") throw new Error(`git grep failed: ${r.out.slice(0, 300)}`);
  return r.out.split("\n").flatMap((line) => {
    const [name = "", match] = line.split("\0");
    if (!match) return [];
    const path = ref === null ? name : name.slice(ref.length + 1);
    return [[path, match] as [string, string]];
  });
}

/**
 * The docs (files matching `docPatterns`) that mention any of the identifiers, in the worktree as it is or as it was
 * at `base`, so a doc still naming what the change removed is found too.
 */
export async function docReferences(
  worktree: string,
  base: string,
  identifiers: string[],
  docPatterns: string[],
): Promise<DocReferences> {
  if (identifiers.length === 0 || docPatterns.length === 0) return { docs: [], frozenAdrs: [] };
  const git = new Git(worktree);
  const found = [
    ...(await grep(git, base, identifiers, docPatterns)),
    ...(await grep(git, null, identifiers, docPatterns)),
  ].filter(([path]) => !NEVER(path) && !/[*?[\]{}]/.test(path));
  const mentioning = new Map<string, Set<string>>();
  for (const [path, identifier] of found) {
    const paths = mentioning.get(identifier) ?? new Set<string>();
    mentioning.set(identifier, paths.add(path));
  }
  const byPath = new Map<string, Set<string>>();
  for (const [identifier, paths] of mentioning) {
    // Decision records pile up by nature: they do not make a name common.
    if ([...paths].filter((p) => !isAdr(p)).length > MAX_DOCS_PER_IDENTIFIER) continue;
    for (const path of paths) byPath.set(path, (byPath.get(path) ?? new Set()).add(identifier));
  }
  const out: DocReferences = { docs: [], frozenAdrs: [] };
  for (const path of [...byPath.keys()].sort()) {
    const reference = { path, identifiers: [...(byPath.get(path) ?? [])].sort() };
    const before = isAdr(path) ? await git.tryRun("show", `${base}:${path}`) : null;
    if (before?.ok && isFrozenAdr(before.out)) out.frozenAdrs.push(reference);
    else out.docs.push(reference);
  }
  return out;
}
