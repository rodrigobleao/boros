/** A commit of the default branch, as `git log` gives it. */
export interface Commit {
  sha: string;
  subject: string;
  body: string;
}

/** A Conventional Commit, read from its subject and body. */
export interface ConventionalCommit {
  type: string;
  scope: string | null;
  breaking: boolean;
  summary: string;
}

/**
 * Which part of MAJOR.STABLE.DAILY a release moves (HEART-110): a daily or patch release the third, the promotion
 * of a proven release the second, and only the user's command the first.
 */
export type ReleaseKind = "daily" | "stable" | "major";

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

/** The version of the first release, when the repository has no `vX.Y.Z` tag yet. */
export const FIRST_VERSION: Version = { major: 0, minor: 1, patch: 0 };

/** The subject of every release pull request and its squashed commit. */
export const RELEASE_SUBJECT = /^chore\(release\): v\d+\.\d+\.\d+/;

const SUBJECT = /^(?<type>[a-z]+)(?:\((?<scope>[^)]*)\))?(?<bang>!)?: (?<summary>.+)$/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE: /m;

/** A commit's Conventional Commit parts, or null when its subject does not follow the format. */
export function parseCommit(commit: Pick<Commit, "subject" | "body">): ConventionalCommit | null {
  const m = SUBJECT.exec(commit.subject.trim());
  if (!m?.groups) return null;
  const { type = "", scope, bang, summary = "" } = m.groups;
  return {
    type,
    scope: scope ? scope : null,
    breaking: bang === "!" || BREAKING_FOOTER.test(commit.body),
    summary: summary.trim(),
  };
}

/**
 * Whether the commits call for a release: a feat, fix or perf, breaking or not. Only other types (docs, chore, test,
 * ci, build, refactor) or no commit at all: no release. What they contain never decides the number (HEART-110).
 */
export function releasable(commits: Array<Pick<Commit, "subject" | "body">>): boolean {
  for (const c of commits) {
    if (RELEASE_SUBJECT.test(c.subject)) continue;
    const parsed = parseCommit(c);
    if (!parsed) continue;
    if (parsed.breaking || parsed.type === "feat" || parsed.type === "fix" || parsed.type === "perf")
      return true;
  }
  return false;
}

/** `vX.Y.Z` read as a version; null for any other tag. */
export function parseTag(tag: string): Version | null {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function formatVersion(v: Version): string {
  return `${v.major}.${v.minor}.${v.patch}`;
}

export function compareVersions(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/** The newest `vX.Y.Z` tag among `tags`, or null when none is a version. */
export function latestTag(tags: string[]): { tag: string; version: Version } | null {
  let best: { tag: string; version: Version } | null = null;
  for (const tag of tags) {
    const version = parseTag(tag);
    if (version && (!best || compareVersions(version, best.version) > 0)) best = { tag, version };
  }
  return best;
}

/** A stable release: MAJOR.STABLE.0, a promoted release, the first release or a major. */
export function isStable(v: Version): boolean {
  return v.patch === 0;
}

/**
 * The next version (HEART-110, MAJOR.STABLE.DAILY): the first release is always v0.1.0; afterwards a daily or patch
 * release bumps the third number, a promotion the second (on the same commit), and a major the first, only on the
 * user's command.
 */
export function nextVersion(last: Version | null, kind: ReleaseKind): Version {
  if (!last) return kind === "major" ? { major: 1, minor: 0, patch: 0 } : FIRST_VERSION;
  if (kind === "major") return { major: last.major + 1, minor: 0, patch: 0 };
  if (kind === "stable") return { major: last.major, minor: last.minor + 1, patch: 0 };
  return { major: last.major, minor: last.minor, patch: last.patch + 1 };
}
