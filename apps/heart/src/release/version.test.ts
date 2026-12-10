import { describe, expect, it } from "vitest";
import {
  formatVersion,
  isStable,
  latestTag,
  nextVersion,
  parseCommit,
  parseTag,
  releasable,
  type Version,
} from "./version";

const c = (subject: string, body = "") => ({ subject, body });

describe("whether the commits since the last tag call for a release", () => {
  it("releases for a feat, a fix, a perf or a breaking change", () => {
    expect(releasable([c("feat(HEART-1): b")])).toBe(true);
    expect(releasable([c("fix(FIX-1): a")])).toBe(true);
    expect(releasable([c("perf: faster tick")])).toBe(true);
    expect(releasable([c("feat(api)!: drop v1")])).toBe(true);
    expect(releasable([c("refactor: settings", "BREAKING CHANGE: rename x to y")])).toBe(true);
  });

  it("cuts no release with only docs, chore, test, ci, build or refactor commits", () => {
    const quiet = ["docs: a", "chore: b", "test: c", "ci: d", "build: e", "refactor: f"].map((s) => c(s));
    expect(releasable(quiet)).toBe(false);
    expect(releasable([])).toBe(false);
  });

  it("ignores earlier release commits and subjects that are not Conventional Commits", () => {
    expect(releasable([c("chore(release): v0.1.0"), c("Merge branch 'x'")])).toBe(false);
  });
});

describe("MAJOR.STABLE.DAILY", () => {
  const v = (tag: string): Version => {
    const parsed = parseTag(tag);
    if (!parsed) throw new Error(tag);
    return parsed;
  };

  it("is v0.1.0 for the first release ever", () => {
    expect(latestTag(["prey-1", "nightly"])).toBeNull();
    expect(nextVersion(null, "daily")).toEqual({ major: 0, minor: 1, patch: 0 });
  });

  it("bumps the third number for a daily or fix release, whatever the commits", () => {
    expect(formatVersion(nextVersion(v("v0.3.2"), "daily"))).toBe("0.3.3");
  });

  it("bumps the second number for a promotion, and the daily after it continues from there", () => {
    const stable = nextVersion(v("v0.3.5"), "stable");
    expect(formatVersion(stable)).toBe("0.4.0");
    expect(isStable(stable)).toBe(true);
    expect(formatVersion(nextVersion(stable, "daily"))).toBe("0.4.1");
    expect(isStable(v("v0.4.1"))).toBe(false);
  });

  it("bumps major only for the user's command", () => {
    expect(formatVersion(nextVersion(v("v0.9.1"), "major"))).toBe("1.0.0");
    expect(formatVersion(nextVersion(v("v1.4.2"), "major"))).toBe("2.0.0");
  });

  it("never changes major without the user's command, over commit mixes and versions below and above 1.0", () => {
    const mixes = [
      [c("feat!: a")],
      [c("fix: a"), c("feat(x)!: b")],
      [c("feat: a"), c("refactor: b", "BREAKING CHANGE: c")],
      [c("fix: a")],
      [c("perf: a"), c("feat: b")],
    ];
    for (const tag of ["v0.1.0", "v0.3.2", "v0.9.9", "v1.0.0", "v1.2.3", "v3.0.7"]) {
      const last = v(tag);
      for (const commits of mixes) {
        expect(releasable(commits)).toBe(true);
        for (const kind of ["daily", "stable"] as const)
          expect([tag, kind, nextVersion(last, kind).major]).toEqual([tag, kind, last.major]);
      }
    }
  });

  it("takes the newest version tag", () => {
    expect(latestTag(["v0.9.0", "v0.10.2", "v0.2.0", "x"])?.tag).toBe("v0.10.2");
  });
});

describe("parseCommit", () => {
  it("reads type, scope and summary", () => {
    expect(parseCommit(c("feat(HEART-64): releases"))).toEqual({
      type: "feat",
      scope: "HEART-64",
      breaking: false,
      summary: "releases",
    });
  });
});
