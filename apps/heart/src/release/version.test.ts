import { describe, expect, it } from "vitest";
import { bumpOf, latestTag, nextVersion, parseCommit } from "./version";

const c = (subject: string, body = "") => ({ subject, body });

describe("the bump from the commits since the last tag", () => {
  it("bumps major for a breaking change marked with !", () => {
    expect(bumpOf([c("fix: a"), c("feat(api)!: drop v1")])).toBe("major");
  });

  it("bumps major for a BREAKING CHANGE footer", () => {
    expect(bumpOf([c("refactor: settings", "Moves things.\n\nBREAKING CHANGE: rename x to y")])).toBe(
      "major",
    );
  });

  it("bumps minor for a feat", () => {
    expect(bumpOf([c("fix: a"), c("feat(HEART-1): b"), c("docs: c")])).toBe("minor");
  });

  it("bumps patch for a fix or a perf", () => {
    expect(bumpOf([c("fix(FIX-1): a")])).toBe("patch");
    expect(bumpOf([c("perf: faster tick")])).toBe("patch");
  });

  it("cuts no release with only docs, chore, test, ci, build or refactor commits", () => {
    const quiet = ["docs: a", "chore: b", "test: c", "ci: d", "build: e", "refactor: f"].map((s) => c(s));
    expect(bumpOf(quiet)).toBeNull();
  });

  it("ignores earlier release commits and subjects that are not Conventional Commits", () => {
    expect(bumpOf([c("chore(release): v0.1.0"), c("Merge branch 'x'")])).toBeNull();
  });
});

describe("the next version", () => {
  it("is v0.1.0 when the repository has no vX.Y.Z tag", () => {
    expect(latestTag(["prey-1", "nightly"])).toBeNull();
    expect(nextVersion(null, "major")).toEqual({ major: 0, minor: 1, patch: 0 });
  });

  it("applies the bump to the newest version tag", () => {
    const last = latestTag(["v0.9.0", "v0.10.2", "v0.2.0", "x"]);
    expect(last?.tag).toBe("v0.10.2");
    const v = last?.version ?? null;
    expect(nextVersion(v, "patch")).toEqual({ major: 0, minor: 10, patch: 3 });
    expect(nextVersion(v, "minor")).toEqual({ major: 0, minor: 11, patch: 0 });
    expect(nextVersion(v, "major")).toEqual({ major: 1, minor: 0, patch: 0 });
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
