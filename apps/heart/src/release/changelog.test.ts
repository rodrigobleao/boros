import { describe, expect, it } from "vitest";
import { brainEntries, CHANGELOG_HEADER, insertSection, releaseNotes, renderSection } from "./changelog";

const commit = (subject: string, body = "") => ({ sha: subject, subject, body });

describe("a release's changelog section", () => {
  it("groups the commits into Added, Changed, Removed and Fixed, in Keep a Changelog order", () => {
    const section = renderSection("1.2.0", "2026-12-09", [
      commit("fix(FIX-3): tick stalls"),
      commit("feat(HEART-64): releases"),
      commit("perf: faster reconcile"),
      commit("feat!: remove the roles matrix"),
      commit("docs: typo"),
      commit("refactor(api)!: rename settings", "BREAKING CHANGE: x"),
    ]);
    expect(section).toBe(
      [
        "## [1.2.0] - 2026-12-09",
        "",
        "### Added",
        "",
        "- releases (HEART-64)",
        "",
        "### Changed",
        "",
        "- faster reconcile",
        "- **Breaking:** rename settings (api)",
        "",
        "### Removed",
        "",
        "- **Breaking:** remove the roles matrix",
        "",
        "### Fixed",
        "",
        "- tick stalls (FIX-3)",
        "",
      ].join("\n"),
    );
  });
});

describe("adding the section to CHANGELOG.md", () => {
  const section = "## [0.2.0] - 2026-12-09\n\n### Fixed\n\n- a\n";

  it("starts a missing changelog with the Keep a Changelog header", () => {
    const out = insertSection(null, section);
    expect(out.startsWith(CHANGELOG_HEADER.trimEnd())).toBe(true);
    expect(out.endsWith(section)).toBe(true);
  });

  it("puts the section above the newest release and leaves the rest as it was", () => {
    const old = `${CHANGELOG_HEADER}\n## [0.1.0] - 2026-12-01\n\n### Added\n\n- first\n`;
    const out = insertSection(old, section);
    expect(out).toBe(`${CHANGELOG_HEADER}\n${section}\n## [0.1.0] - 2026-12-01\n\n### Added\n\n- first\n`);
  });
});

describe("the brain entries of a release", () => {
  const brain = (entries: string) =>
    `# Brain changelog\n\nIntro.\n\n## [Unreleased]\n\n${entries}\n## [0.0.1]\n\n- old\n`;

  it("are the Unreleased entries added since the previous release, under their headings", () => {
    const before = brain("### Changed\n- Head rules: a\n  continued.\n");
    const after = brain(
      "### Changed\n- Head rules: a\n  continued.\n- Defaults: b\n  more.\n\n### Added\n- c\n",
    );
    expect(brainEntries(before, after)).toBe("### Changed\n\n- Defaults: b\n  more.\n\n### Added\n\n- c");
  });

  it("are every Unreleased entry for the first release", () => {
    expect(brainEntries(null, brain("### Changed\n- a\n"))).toBe("### Changed\n\n- a");
  });

  it("include the entries of the brain/changelog.d fragments, merged under their headings", () => {
    expect(
      brainEntries(null, "# Brain changelog\n", [
        "### Changed\n- a\n  continued.\n",
        "### Added\n- b\n\n### Changed\n- c\n",
      ]),
    ).toBe("### Changed\n\n- a\n  continued.\n- c\n\n### Added\n\n- b");
  });

  it("follow the changelog section in the release notes", () => {
    expect(releaseNotes("## [0.1.0] - d\n\n### Fixed\n\n- x\n", "### Changed\n\n- a")).toBe(
      "## [0.1.0] - d\n\n### Fixed\n\n- x\n\n## Brain\n\n### Changed\n\n- a\n",
    );
    expect(releaseNotes("## [0.1.0] - d\n", "")).toBe("## [0.1.0] - d\n");
  });
});
