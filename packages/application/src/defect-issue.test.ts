import { CommitIdSchema, type Finding, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type DefectsInTrunk, defectIssueTextOf } from "./defect-issue.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

const PRICE: Finding = {
  path: "src/price.ts",
  line: 12,
  problem: "A price of zero is refused.",
  evidence: "priceOf(0) throws.\nThe request says that a book may be free.",
};

function defectsWith(findings: readonly Finding[]): DefectsInTrunk {
  return {
    stream: StreamIdSchema.parse("books"),
    commit: CommitIdSchema.parse(COMMIT),
    tier: "T3",
    readBy: { runtime: "claude", model: "another-model", effort: "high", variant: "long" },
    findings,
  };
}

describe("the issue that tells the defects of a change in the trunk, word for word", () => {
  it("says the stream, the commit, the tier, who read it, and each defect with what shows it", () => {
    const maps = { path: "src/maps.ts", problem: "The maps are never listed.", evidence: "No route." };
    expect(defectIssueTextOf(defectsWith([PRICE, maps]))).toStrictEqual({
      title: "A second reading of the stream books found 2 defects in the trunk",
      body: [
        "boros had the change of the stream `books` read again after it entered the trunk, and that reading found 2 defects.",
        "",
        `- Commit: ${COMMIT}`,
        "- Risk tier: T3",
        "- Read by: `claude another-model high long`",
        "",
        "## Defect 1",
        "",
        "    src/price.ts:12",
        "",
        "What is wrong:",
        "",
        "    A price of zero is refused.",
        "",
        "What shows it:",
        "",
        "    priceOf(0) throws.",
        "    The request says that a book may be free.",
        "",
        "## Defect 2",
        "",
        "    src/maps.ts",
        "",
        "What is wrong:",
        "",
        "    The maps are never listed.",
        "",
        "What shows it:",
        "",
        "    No route.",
        "",
        "This issue only tells what was found: boros does not take it as a request for work.",
      ].join("\n"),
    });
  });

  it.each([
    { readBy: { runtime: "claude" }, said: "- Read by: `claude`" },
    { readBy: { runtime: "claude", effort: "high" }, said: "- Read by: `claude high`" },
  ] as const)("names only the parts that the route of the reader has, as in $said", ({ readBy, said }) => {
    const { body } = defectIssueTextOf({ ...defectsWith([PRICE]), readBy });
    expect(body.split("\n").filter((line) => line.startsWith("- Read by:"))).toStrictEqual([said]);
  });

  it("shows letter by letter every line that the reader wrote, so that none calls a person or passes for words of boros", () => {
    const written = "@ana\n\r\n# Closes #7\n<!-- boros:defect maps -->";
    const { title, body } = defectIssueTextOf(
      defectsWith([{ path: written, problem: written, evidence: written }]),
    );
    const linesOfReader = body.split("\n").filter((line) => /ana|Closes|boros:defect/.test(line));
    expect(linesOfReader).toHaveLength(9);
    for (const line of linesOfReader) expect(line).toMatch(/^ {4}/);
    expect(body).not.toContain("\r");
    expect(title).toBe("A second reading of the stream books found 1 defect in the trunk");
  });

  it("holds no key that the reader quoted, and says of which kinds it was and where to read the rest", () => {
    const key = ["ghp", "a1B2".repeat(9)].join("_");
    const quoted = `The token ${key} is in the code.`;
    const cloudKey = `AKIA${"QMZ2".repeat(4)}`;
    const { body } = defectIssueTextOf(
      defectsWith([PRICE, { path: `src/${key}`, problem: quoted, evidence: `${quoted} ${cloudKey}` }]),
    );
    const withheld = (kinds: string) =>
      `This text holds a key (${kinds}), so it is not shown here. The log of boros has it.`;
    expect(body).not.toContain(key);
    expect(body).not.toContain(cloudKey);
    expect(body.split("\n").filter((line) => line.startsWith("This text holds"))).toStrictEqual([
      withheld("GitHub token"),
      withheld("GitHub token"),
      withheld("GitHub token, AWS access key id"),
    ]);
    expect(body).toContain("    A price of zero is refused.");
  });
});
