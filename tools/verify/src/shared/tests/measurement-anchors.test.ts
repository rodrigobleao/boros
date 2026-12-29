import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { anchorsOfMarkdownHeadings, MEASUREMENTS_PATH, makeSlugOfHeading } from "../measurement-anchors.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..", "..");
const HEADING_LINE_OF_THE_REAL_MEASUREMENTS = /^#{1,6} \S/;
const ANCHOR_THAT_A_REASON_LINE_CAN_WRITE = /^[^\s"]+$/;

describe("the slug that GitHub makes of a heading", () => {
  it.each([
    ["Measurements", "measurements"],
    ["Phase 1: the skeleton", "phase-1-the-skeleton"],
    ["Phase 3: streams and verification", "phase-3-streams-and-verification"],
    ["What was checked against the real services", "what-was-checked-against-the-real-services"],
    ["After the phases: can boros verify itself?", "after-the-phases-can-boros-verify-itself"],
    [
      "After the phases: boros publishes by itself, and works on two streams at once",
      "after-the-phases-boros-publishes-by-itself-and-works-on-two-streams-at-once",
    ],
    [
      "After the phases: the map of a project, with and without",
      "after-the-phases-the-map-of-a-project-with-and-without",
    ],
  ])("of the real heading %s is %s", (heading, slug) => {
    expect(makeSlugOfHeading(heading)).toBe(slug);
  });

  it.each([
    ["puts one hyphen for each of several spaces", "Two  spaces   here", "two--spaces---here"],
    ["keeps a hyphen and puts one more on each side of it", "Before - after", "before---after"],
    ["leaves two hyphens where a sign stood between spaces", "Runs & gates", "runs--gates"],
    ["keeps the underscore and the hyphen of a name", "MAX_ROUNDS in run-loop", "max_rounds-in-run-loop"],
    ["drops the point of a number", "3.8 more rounds, at 100%", "38-more-rounds-at-100"],
    [
      "drops brackets, quotes and slashes",
      "The \"cap\" (of a 'run') in src/run.ts",
      "the-cap-of-a-run-in-srcrunts",
    ],
    ["drops the marks of code and of stress", "`pnpm verify` and *all* of it", "pnpm-verify-and-all-of-it"],
    ["keeps the letters of other alphabets", "Café ÜBER straße", "café-über-straße"],
    ["drops every sign of a heading that has only signs", "?!", ""],
  ])("%s", (_what, heading, slug) => {
    expect(makeSlugOfHeading(heading)).toBe(slug);
  });
});

describe("the anchors of the headings of a document", () => {
  it("are one for each heading, of any of the six levels", () => {
    const markdown = "# One\n\ntext\n\n## Two\n### Three\n#### Four\n##### Five\n###### Six\n";

    expect(anchorsOfMarkdownHeadings(markdown)).toEqual(
      new Set(["one", "two", "three", "four", "five", "six"]),
    );
  });

  it("count a heading that appears again, from one, and each heading by itself", () => {
    const markdown = [
      "## What was run",
      "## Against the targets",
      "### What was run",
      "## What was run?",
      "## Against the targets",
      "## WHAT WAS RUN",
    ].join("\n");

    expect(anchorsOfMarkdownHeadings(markdown)).toEqual(
      new Set([
        "what-was-run",
        "against-the-targets",
        "what-was-run-1",
        "what-was-run-2",
        "against-the-targets-1",
        "what-was-run-3",
      ]),
    );
  });

  it.each([
    ["a line of text", "Phase 1: the skeleton\n"],
    ["a sign in the middle of a line", "the issue #12 was closed\n"],
    ["a sign with no space after it", "#12 was closed\n"],
    ["seven signs", "####### Too deep\n"],
    ["a line that starts four spaces in", "    # Shown as code\n"],
    ["a document with nothing in it", ""],
  ])("are none for %s", (_what, markdown) => {
    expect(anchorsOfMarkdownHeadings(markdown)).toEqual(new Set());
  });

  it.each([
    ["spaces after it", "## The cap of rounds   \n"],
    ["signs that close it", "## The cap of rounds ##\n"],
    ["up to three spaces before it", "   ## The cap of rounds\n"],
    ["a tab after its signs", "##\tThe cap of rounds\n"],
    ["line endings of Windows", "## The cap of rounds\r\ntext\r\n"],
    ["no line ending", "## The cap of rounds"],
  ])("read a heading written with %s", (_what, markdown) => {
    expect(anchorsOfMarkdownHeadings(markdown)).toEqual(new Set(["the-cap-of-rounds"]));
  });

  it("keep a sign that is a part of the text of the heading", () => {
    expect(anchorsOfMarkdownHeadings("## The sign # in a heading\n")).toEqual(
      new Set(["the-sign--in-a-heading"]),
    );
  });

  it.each([
    ["backticks", "```"],
    ["tildes", "~~~"],
  ])("leave out a line between fences of %s, and count the headings on both sides", (_what, fence) => {
    const markdown = `## Before\n\n${fence}sh\n# a note in a script\n${fence}\n\n## After\n`;

    expect(anchorsOfMarkdownHeadings(markdown)).toEqual(new Set(["before", "after"]));
  });
});

describe("the measurements of this repository", () => {
  const markdown = readFileSync(join(REPOSITORY_ROOT, MEASUREMENTS_PATH), "utf8");
  const headingLines = markdown
    .split("\n")
    .filter((line) => HEADING_LINE_OF_THE_REAL_MEASUREMENTS.test(line));
  const anchors = anchorsOfMarkdownHeadings(markdown);

  it("are kept in docs/measurements.md", () => {
    expect(MEASUREMENTS_PATH).toBe("docs/measurements.md");
  });

  it("give every heading an anchor of its own, which a reason line can write", () => {
    expect(headingLines.length).toBeGreaterThan(0);
    expect(anchors.size).toBe(headingLines.length);
    for (const anchor of anchors) expect(anchor).toMatch(ANCHOR_THAT_A_REASON_LINE_CAN_WRITE);
  });
});
