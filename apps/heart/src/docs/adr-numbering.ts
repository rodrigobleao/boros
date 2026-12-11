import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Git } from "../git";

/**
 * ADRs numbered at merge (HEART-113). A card that records a decision adds `<dir>/adr/NNNN-what.md` with the next
 * number free on its own base. Cards run at once, so two of them may take the same number: when a card merges, each
 * ADR it adds whose number the default branch already holds takes the next free number, and every link the branch's
 * files make to it is rewritten. An ADR whose number is still free keeps it.
 */

/** A numbered decision record: `<dir>/adr/NNNN-what.md`, the number four digits or more. */
export interface NumberedAdr {
  path: string;
  /** The folder that holds it (`docs/adr`). */
  folder: string;
  number: number;
  /** The digits of the number as written (their count is kept when renumbering). */
  digits: string;
  /** What follows the number and its dash: `what.md`. */
  rest: string;
}

/** A renumbered ADR. */
export interface AdrRenumbering {
  from: string;
  to: string;
}

const NUMBERED = /^((?:.*\/)?adr)\/(\d{4,})-([^/]+\.md)$/;

/** The numbered ADR a path names, or null when it names none. */
export function numberedAdr(path: string): NumberedAdr | null {
  const m = NUMBERED.exec(path);
  if (!m) return null;
  const [, folder = "", digits = "", rest = ""] = m;
  return { path, folder, number: Number(digits), digits, rest };
}

function adrs(listing: string): NumberedAdr[] {
  return listing
    .split("\n")
    .map(numberedAdr)
    .filter((a): a is NumberedAdr => a !== null);
}

/** The numbered ADRs a branch adds since it left `base`. */
export async function addedAdrs(git: Git, base: string): Promise<NumberedAdr[]> {
  return adrs(await git.run("diff", "--name-only", "--diff-filter=A", `${base}...HEAD`));
}

/**
 * Numbers taken by more than one ADR in the same folder at `ref` (`folder/NNNN`), among `folders` (every folder when
 * absent); empty when none.
 */
export async function duplicateAdrs(
  git: Git,
  ref = "HEAD",
  folders?: ReadonlySet<string>,
): Promise<string[]> {
  const seen = new Map<string, number>();
  for (const a of adrs(await git.run("ls-tree", "-r", "--name-only", ref))) {
    if (folders && !folders.has(a.folder)) continue;
    const key = `${a.folder}/${a.digits}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([k]) => k);
}

/**
 * What the branch's new ADRs must be renamed to so no number of their folder is taken twice once they land on
 * `base`: each one whose number another file holds on `base` takes the next number above every number in use, in the
 * order the branch numbered them. Empty when every number is still free.
 */
export async function plannedAdrRenumbering(git: Git, base: string): Promise<AdrRenumbering[]> {
  const added = await addedAdrs(git, base);
  if (added.length === 0) return [];
  const onBase = adrs(await git.run("ls-tree", "-r", "--name-only", base));
  const out: AdrRenumbering[] = [];
  for (const folder of new Set(added.map((a) => a.folder))) {
    const mine = added
      .filter((a) => a.folder === folder)
      .sort((a, b) => a.number - b.number || a.rest.localeCompare(b.rest));
    const paths = new Set(mine.map((a) => a.path));
    // A file the default branch also added under the same name is a conflict for the rebase, not a renumbering.
    const taken = new Set(
      onBase.filter((a) => a.folder === folder && !paths.has(a.path)).map((a) => a.number),
    );
    const used = new Set([...taken, ...mine.map((a) => a.number)]);
    for (const a of mine) {
      if (!taken.has(a.number)) continue;
      const next = Math.max(0, ...used) + 1;
      used.add(next);
      out.push({ from: a.path, to: `${folder}/${String(next).padStart(a.digits.length, "0")}-${a.rest}` });
    }
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrite a text for the renumberings: each old file name (with or without `.md`) becomes the new one, a link's text
 * that names the old number (`[0062](0062-what.md)`) and a mention `ADR 0062` take the new number, and in the renamed
 * ADR itself (`own`) its title `# 0062.` does too. New numbers are above every number in use, so a rename never
 * chains into another.
 */
export function renumberAdrText(text: string, renames: AdrRenumbering[], own?: string): string {
  let out = text;
  for (const r of renames) {
    const a = numberedAdr(r.from);
    const b = numberedAdr(r.to);
    if (!a || !b) continue;
    const oldStem = `${a.digits}-${a.rest.replace(/\.md$/, "")}`;
    const newStem = `${b.digits}-${b.rest.replace(/\.md$/, "")}`;
    out = out.replace(
      new RegExp(
        `\\[([^\\]\\n]*?)(?<!\\d)${a.digits}(?!\\d)([^\\]\\n]*)\\]\\(([^)\\s]*?)${escapeRegExp(oldStem)}`,
        "g",
      ),
      `[$1${b.digits}$2]($3${oldStem}`,
    );
    out = out.split(oldStem).join(newStem);
    out = out.replace(new RegExp(`\\bADR([ -])${a.digits}(?!\\d)`, "g"), `ADR$1${b.digits}`);
    if (own === r.to) out = out.replace(new RegExp(`^# ${a.digits}(?!\\d)`, "m"), `# ${b.digits}`);
  }
  return out;
}

/**
 * Number the branch's new ADRs so none repeats a number of `base` (see plannedAdrRenumbering). The branch is squashed
 * into one commit (`message`) holding the renamed files and every link the branch's files make to them. Returns what
 * was renamed; nothing is touched when nothing must be. Call it with `base` fetched and the worktree clean.
 */
export async function numberAdrs(
  git: Git,
  worktree: string,
  base: string,
  message: string,
): Promise<AdrRenumbering[]> {
  const renames = await plannedAdrRenumbering(git, base);
  if (renames.length === 0) return [];
  const changed = (await git.run("diff", "--name-only", "--diff-filter=d", `${base}...HEAD`))
    .split("\n")
    .filter((f) => f !== "");
  const fork = await git.run("merge-base", "HEAD", base);
  await git.run("reset", "--soft", fork);
  for (const r of renames) await git.run("mv", r.from, r.to);
  const moved = new Map(renames.map((r) => [r.from, r.to]));
  for (const file of new Set(changed.map((f) => moved.get(f) ?? f))) {
    const abs = join(worktree, file);
    if (!existsSync(abs)) continue;
    const before = readFileSync(abs, "utf8");
    if (before.includes("\u0000")) continue; // binary
    const after = renumberAdrText(before, renames, file);
    if (after !== before) writeFileSync(abs, after);
  }
  await git.run("add", "-A");
  await git.run("commit", "--allow-empty", "-m", message);
  return renames;
}
