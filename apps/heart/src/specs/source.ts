import { type CardDraft, readSpec, type SpecReading } from "./reader";

/**
 * The spec folders merged on a repository's default branch, read for spec-backed cards (ADR 0036). `repo` is the
 * repository's name in its project; null when that repository's merged files cannot be read here.
 */
export type SpecSource = (repo: string, dir: string) => SpecReading | null;

/** Reads specs from local checkouts of each repository's default branch: `checkoutOf(repo)`, null when there is none. */
export function checkoutSpecs(checkoutOf: (repo: string) => string | null): SpecSource {
  return (repo, dir) => {
    const checkout = checkoutOf(repo);
    return checkout === null ? null : readSpec(checkout, dir);
  };
}

/** The source with each spec read once: one listing asks for the same spec once per phase. */
export function memoSpecs(source: SpecSource): SpecSource {
  const known = new Map<string, SpecReading | null>();
  return (repo, dir) => {
    const key = `${repo}\n${dir}`;
    if (!known.has(key)) known.set(key, source(repo, dir));
    return known.get(key) ?? null;
  };
}

/** The draft of one phase of a spec, when the spec reads without errors and has that phase. */
export function specDraft(source: SpecSource, repo: string, dir: string, phase: string): CardDraft | null {
  const reading = source(repo, dir);
  if (!reading?.ok) return null;
  return reading.drafts.find((d) => d.phase === phase) ?? null;
}
