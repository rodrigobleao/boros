import {
  type Commit,
  compareVersions,
  parseCommit,
  parseTag,
  RELEASE_SUBJECT,
  type Version,
} from "./version";

/** Keep a Changelog groups, in the order the format lists them. */
const GROUPS = ["Added", "Changed", "Removed", "Fixed"] as const;
type Group = (typeof GROUPS)[number];

export const CHANGELOG_HEADER = `# Changelog

All notable changes to boros are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions are MAJOR.STABLE.DAILY: a daily release bumps the
third number, a proven release is promoted to the next stable one, and only the user moves major.

## [Unreleased]
`;

const REMOVAL = /^(remove|drop|delete)\b/i;

/** The group a commit belongs to, or null when its type is not released (docs, chore, test, ci, build, refactor). */
function groupOf(commit: Commit): { group: Group; line: string } | null {
  if (RELEASE_SUBJECT.test(commit.subject)) return null;
  const c = parseCommit(commit);
  if (!c) return null;
  const text = `${c.summary}${c.scope ? ` (${c.scope})` : ""}`;
  const removal = REMOVAL.test(c.summary);
  if (c.breaking) return { group: removal ? "Removed" : "Changed", line: `**Breaking:** ${text}` };
  if (c.type === "feat") return { group: removal ? "Removed" : "Added", line: text };
  if (c.type === "fix") return { group: "Fixed", line: text };
  if (c.type === "perf") return { group: "Changed", line: text };
  return null;
}

/**
 * A release's section in Keep a Changelog format: `## [X.Y.Z] - YYYY-MM-DD`, then Added, Changed, Removed and Fixed
 * from the commits' types. Commits are listed oldest first.
 */
export function renderSection(version: string, date: string, commits: Commit[]): string {
  const grouped = new Map<Group, string[]>();
  for (const commit of commits) {
    const g = groupOf(commit);
    if (!g) continue;
    grouped.set(g.group, [...(grouped.get(g.group) ?? []), g.line]);
  }
  const parts = [`## [${version}] - ${date}`];
  for (const group of GROUPS) {
    const lines = grouped.get(group);
    if (lines) parts.push(`### ${group}\n\n${lines.map((l) => `- ${l}`).join("\n")}`);
  }
  return `${parts.join("\n\n")}\n`;
}

/**
 * The changelog with `section` added above the newest release, below `## [Unreleased]`; a missing changelog starts
 * with the Keep a Changelog header. Nothing else of the file changes.
 */
export function insertSection(changelog: string | null, section: string): string {
  const current = changelog ?? CHANGELOG_HEADER;
  const lines = current.split("\n");
  const at = lines.findIndex((l) => /^## \[/.test(l) && !/^## \[Unreleased\]/i.test(l));
  if (at === -1) return `${current.replace(/\n*$/, "")}\n\n${section}`;
  const before = lines.slice(0, at).join("\n").replace(/\n*$/, "");
  const after = lines.slice(at).join("\n");
  return `${before}\n\n${section}\n${after}`;
}

interface Entry {
  group: string | null;
  text: string;
}

/** The bullets of a run of Keep a Changelog lines, each with its continuation lines, under their `###` heading. */
function entriesOf(lines: string[]): Entry[] {
  const entries: Entry[] = [];
  let group: string | null = null;
  for (const line of lines) {
    if (/^## /.test(line)) break;
    const heading = /^### (.+)$/.exec(line);
    if (heading) {
      group = heading[1]?.trim() ?? null;
      continue;
    }
    if (line.startsWith("- ")) entries.push({ group, text: line });
    else if (/^\s+\S/.test(line) && entries.length > 0) {
      const last = entries[entries.length - 1];
      if (last) last.text = `${last.text}\n${line}`;
    }
  }
  return entries;
}

/** The entries of the `## [Unreleased]` section of brain/CHANGELOG.md, each a bullet with its continuation lines. */
function unreleasedEntries(changelog: string): Entry[] {
  const lines = changelog.split("\n");
  const start = lines.findIndex((l) => /^## \[Unreleased\]/i.test(l));
  return start === -1 ? [] : entriesOf(lines.slice(start + 1));
}

/**
 * The brain entries a release brings: those of brain/CHANGELOG.md's Unreleased section at the release that were not
 * there at the previous one (`previous` null: every one), then those of the brain/changelog.d fragments new or
 * changed since the previous release (`fragments`), grouped under their headings.
 */
export function brainEntries(previous: string | null, current: string, fragments: string[] = []): string {
  const before = new Set(previous ? unreleasedEntries(previous).map((e) => e.text) : []);
  const fresh = [
    ...unreleasedEntries(current).filter((e) => !before.has(e.text)),
    ...fragments.flatMap((f) => entriesOf(f.split("\n"))),
  ];
  const groups = new Map<string, string[]>();
  for (const e of fresh) {
    const key = e.group ?? "";
    groups.set(key, [...(groups.get(key) ?? []), e.text]);
  }
  return [...groups]
    .map(([group, texts]) => (group ? `### ${group}\n\n${texts.join("\n")}` : texts.join("\n")))
    .join("\n\n");
}

/** A GitHub release's notes: the changelog section, then the brain changes it brings. */
export function releaseNotes(section: string, brain: string): string {
  const body = section.trim();
  return brain.trim() ? `${body}\n\n## Brain\n\n${brain.trim()}\n` : `${body}\n`;
}

/** A section of CHANGELOG.md: its version and its lines after the heading. */
interface ChangelogSection {
  version: Version;
  lines: string[];
}

function sectionsOf(changelog: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let current: ChangelogSection | null = null;
  for (const line of changelog.split("\n")) {
    const heading = /^## \[(\d+\.\d+\.\d+)\]/.exec(line);
    if (heading) {
      const version = parseTag(`v${heading[1]}`);
      current = version ? { version, lines: [] } : null;
      if (current) sections.push(current);
      continue;
    }
    if (/^## /.test(line)) {
      current = null;
      continue;
    }
    current?.lines.push(line);
  }
  return sections;
}

/** Whether the changelog has a section for `version` (X.Y.Z). */
export function hasSection(changelog: string, version: string): boolean {
  return sectionsOf(changelog).some(
    (s) => `${s.version.major}.${s.version.minor}.${s.version.patch}` === version,
  );
}

/**
 * A stable release's section (HEART-110): the entries of every daily release after the previous stable one
 * (`after`; null: from the first release) and before the stable one itself (`before`), oldest first, grouped under
 * their Keep a Changelog headings.
 */
export function stableSection(
  changelog: string,
  version: string,
  date: string,
  after: Version | null,
  before: Version,
): string {
  const covered = sectionsOf(changelog)
    .filter(
      (s) => (!after || compareVersions(s.version, after) > 0) && compareVersions(s.version, before) < 0,
    )
    .sort((a, b) => compareVersions(a.version, b.version));
  const groups = new Map<string, string[]>();
  for (const s of covered)
    for (const e of entriesOf(s.lines)) {
      const key = e.group ?? "Changed";
      groups.set(key, [...(groups.get(key) ?? []), e.text]);
    }
  const ordered = [
    ...GROUPS.filter((g) => groups.has(g)),
    ...[...groups.keys()].filter((g) => !GROUPS.some((x) => x === g)),
  ];
  const parts = [`## [${version}] - ${date}`];
  for (const group of ordered) parts.push(`### ${group}\n\n${(groups.get(group) ?? []).join("\n")}`);
  return `${parts.join("\n\n")}\n`;
}
