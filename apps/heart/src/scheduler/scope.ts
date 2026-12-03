/**
 * Write scopes are globs, optionally prefixed with the repository: "api:src/modules/orders/**".
 * Two scopes overlap when they are in the same repository and one's static prefix (the path before the
 * first wildcard) is a path-prefix of the other's. This is deliberately conservative: a false "overlap"
 * only costs parallelism, a false "no overlap" would cost a merge conflict.
 */
export interface Scope {
  repo: string;
  glob: string;
}

export function parseScope(scope: string, defaultRepo: string): Scope {
  const i = scope.indexOf(":");
  return i > 0 ? { repo: scope.slice(0, i), glob: scope.slice(i + 1) } : { repo: defaultRepo, glob: scope };
}

export function staticPrefix(glob: string): string[] {
  const segments = glob.split("/").filter((s) => s.length > 0 && s !== ".");
  const out: string[] = [];
  for (const s of segments) {
    if (/[*?[\]{}!]/.test(s)) break;
    out.push(s);
  }
  return out;
}

function isPrefix(a: string[], b: string[]): boolean {
  return a.length <= b.length && a.every((s, i) => s === b[i]);
}

export function scopesOverlap(a: Scope, b: Scope): boolean {
  if (a.repo !== b.repo) return false;
  const pa = staticPrefix(a.glob);
  const pb = staticPrefix(b.glob);
  return isPrefix(pa, pb) || isPrefix(pb, pa);
}

export function anyOverlap(a: Scope[], b: Scope[]): boolean {
  return a.some((x) => b.some((y) => scopesOverlap(x, y)));
}
