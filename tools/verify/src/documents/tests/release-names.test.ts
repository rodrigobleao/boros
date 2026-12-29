import { describe, expect, it } from "vitest";
import { releaseNameInPathFindings, releaseNameInTitleFindings } from "../release-names.ts";

const FIX =
  "Name it after what it holds, or after a version that exists, such as 0.6.0-alpha.1. The owner names 1.0 when they declare it.";

function refusedPaths(paths: readonly string[]): string[] {
  return paths.flatMap(releaseNameInPathFindings).map((finding) => finding.where);
}

function refusedTitles(texts: readonly string[]): string[] {
  return texts
    .flatMap((text, index) => releaseNameInTitleFindings({ path: `docs/${index}.md`, text }))
    .map((finding) => finding.where);
}

describe("a document named after the release that only the owner declares", () => {
  it("is refused by its path, with what to name it instead", () => {
    expect(releaseNameInPathFindings("docs/release-1.0.md")).toEqual([
      {
        rule: "boros/release-name",
        where: "docs/release-1.0.md",
        problem:
          "The path of the document is named after version 1.0, which only the owner declares, by hand.",
        fix: FIX,
      },
    ]);
  });

  it("is refused by its title, at the line of the title", () => {
    expect(
      releaseNameInTitleFindings({
        path: "docs/plan.md",
        text: "---\nname: plan\n---\n\n# The plan for 1.0\n",
      }),
    ).toEqual([
      {
        rule: "boros/release-name",
        where: "docs/plan.md:5",
        problem:
          "The title of the document is named after version 1.0, which only the owner declares, by hand.",
        fix: FIX,
      },
    ]);
  });

  it("is refused however the version is written", () => {
    expect(
      refusedPaths([
        "docs/1.0.md",
        "docs/v1.0.0-notes.md",
        "docs/V1/plan.md",
        "docs/boros1.0.md",
        "docs/v1-plan.md",
        "docs/plan-v1.md",
      ]),
    ).toEqual([
      "docs/1.0.md",
      "docs/v1.0.0-notes.md",
      "docs/V1/plan.md",
      "docs/boros1.0.md",
      "docs/v1-plan.md",
      "docs/plan-v1.md",
    ]);
  });
});

describe("a document named after another version, or that only speaks of 1.0", () => {
  it("is let through when the number is part of another one", () => {
    expect(
      refusedPaths([
        "docs/0.1.0.md",
        "docs/11.0.md",
        "docs/1.05.md",
        "docs/v10.md",
        "docs/v1.5.md",
        "docs/dev1.md",
        "docs/v1a.md",
      ]),
    ).toEqual([]);
  });

  it("is let through when 1.0 is in its text and not in its title", () => {
    expect(
      refusedTitles([
        "# Charter of boros 0.5\n\nVersion 1.0 is declared by the owner.\n",
        "Version 1.0.\n",
        "",
      ]),
    ).toEqual([]);
  });

  it("is let through when only a later heading names 1.0, since the title is the first one", () => {
    expect(refusedTitles(["# Charter\n\n# Before 1.0\n", "## Notes on 1.0\n"])).toEqual([]);
  });
});
