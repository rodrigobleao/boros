/**
 * Write scopes are globs, optionally prefixed with the repository: "api:src/modules/orders/**".
 * Two scopes overlap when they are in the same repository and some path could match both. Their segments are compared
 * pairwise from the root: two plain names must be equal, a name with `*` or `?` in it (`vitest*.config.ts`) must be able
 * to match a name the other segment matches, and a `**` or bare `*` segment, any other glob syntax, or one scope ending
 * before the other (a folder holds what lies under it) counts as an overlap. This is deliberately conservative: a false
 * "overlap" only costs parallelism, a false "no overlap" would cost a merge conflict.
 */
export interface Scope {
  repo: string;
  glob: string;
}

export function parseScope(scope: string, defaultRepo: string): Scope {
  const i = scope.indexOf(":");
  return i > 0 ? { repo: scope.slice(0, i), glob: scope.slice(i + 1) } : { repo: defaultRepo, glob: scope };
}

const WILDCARD = /[*?[\]{}!]/;

function segmentsOf(glob: string): string[] {
  return glob.split("/").filter((s) => s.length > 0 && s !== ".");
}

export function staticPrefix(glob: string): string[] {
  const out: string[] = [];
  for (const s of segmentsOf(glob)) {
    if (WILDCARD.test(s)) break;
    out.push(s);
  }
  return out;
}

/**
 * Whether two path segments can name the same file or folder. Segments made of plain characters, `*` and `?` are
 * compared exactly; any other glob syntax (classes, braces, negation, escapes) counts as matching.
 */
function segmentsMeet(a: string, b: string): boolean {
  if (a === b) return true;
  if (/[[\]{}!\\]/.test(a) || /[[\]{}!\\]/.test(b)) return true;
  if (!WILDCARD.test(a) && !WILDCARD.test(b)) return false;
  return patternsMeet(a, b);
}

/** Whether two patterns of plain characters, `*` (any run) and `?` (one character) match a common string. */
function patternsMeet(p: string, q: string): boolean {
  const memo = new Map<number, boolean>();
  const go = (i: number, j: number): boolean => {
    const key = i * (q.length + 1) + j;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let out: boolean;
    if (i === p.length && j === q.length) out = true;
    else if (p[i] === "*") out = go(i + 1, j) || (j < q.length && go(i, j + 1));
    else if (q[j] === "*") out = go(i, j + 1) || (i < p.length && go(i + 1, j));
    else if (i === p.length || j === q.length) out = false;
    else out = (p[i] === "?" || q[j] === "?" || p[i] === q[j]) && go(i + 1, j + 1);
    memo.set(key, out);
    return out;
  };
  return go(0, 0);
}

export function scopesOverlap(a: Scope, b: Scope): boolean {
  if (a.repo !== b.repo) return false;
  const sa = segmentsOf(a.glob);
  const sb = segmentsOf(b.glob);
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const x = sa[i] as string;
    const y = sb[i] as string;
    // `**` may span any number of folders and a bare `*` any folder: past them, keep today's prefix rule.
    if (x === "**" || y === "**" || x === "*" || y === "*") return true;
    if (!segmentsMeet(x, y)) return false;
  }
  return true;
}

/**
 * The coarser rule: one scope's static prefix (the path before its first wildcard) is a path-prefix of the other's, so
 * a file-name pattern stands for its whole folder. Exclusive paths keep it (see scopesMeet in concurrency.ts).
 */
export function foldersOverlap(a: Scope, b: Scope): boolean {
  if (a.repo !== b.repo) return false;
  const pa = staticPrefix(a.glob);
  const pb = staticPrefix(b.glob);
  const isPrefix = (x: string[], y: string[]) => x.length <= y.length && x.every((s, i) => s === y[i]);
  return isPrefix(pa, pb) || isPrefix(pb, pa);
}

export function anyOverlap(a: Scope[], b: Scope[]): boolean {
  return a.some((x) => b.some((y) => scopesOverlap(x, y)));
}
