import { CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_SHOWN_PATCH_CHARS, secondReadingBriefOf } from "./second-reading-brief.ts";

const commit = CommitIdSchema.parse("c".repeat(40));
const input = {
  stream: StreamIdSchema.parse("sell-books"),
  commit,
  tier: "T3",
  intent: "Sell books.",
  steps: [{ title: "Add the model", instructions: "Write the model of a book." }],
  assumptions: ["The price is in cents."],
  patch: "diff --git a/src/a.ts b/src/a.ts\n+one\n",
  wasReviewed: true,
  guidance: "Leave style to the linter.\n",
} as const;

const briefWithPatchOf = (chars: number) => secondReadingBriefOf({ ...input, patch: "x".repeat(chars) });

describe("what whoever reads a merged change again is told", () => {
  it("is that the change is in the trunk and passed a review, the request, the patch, how to read the rest and how to answer", () => {
    expect(secondReadingBriefOf(input)).toBe(
      [
        "You are reading a change that is already in the trunk of this repository. An earlier review passed it, and you are asked for what that review missed. Someone else wrote it. Nothing waits for your answer, and the change stays in the trunk whatever you find: each problem that you name is recorded. You may read and run anything here, and change nothing.",
        "What the change is for:\nSell books.",
        "The steps it was meant to carry out, with what each one asked:\n\n1. Add the model\nWrite the model of a book.",
        "What the planner took for granted, where the request did not say:\n- The price is in cents.",
        `Its risk tier is T3, and it entered the trunk as ${commit}.`,
        `This folder is the repository of the project, with no file checked out. Read it through git, as the change left it: \`git show ${commit}:<path>\` prints a file, \`git grep -n <text> ${commit}\` searches them all, and \`git log -p ${commit}\` shows each commit with its patch, the newest first. The newest ones, whose messages name the stream sell-books, are this change.`,
        "The change, as one patch:\n\ndiff --git a/src/a.ts b/src/a.ts\n+one\n",
        "Leave style to the linter.",
        "Read the whole change, as a first review does, and name every problem that you can show.",
        "Answer approve when you found no problem that has evidence. Otherwise answer reject, with one finding for each problem: only the first 10 are kept.",
      ].join("\n\n"),
    );
  });

  it("says that nobody read the change before when its tier asked for no review", () => {
    const brief = secondReadingBriefOf({ ...input, wasReviewed: false });
    expect(brief).toContain(
      "You are reading a change that is already in the trunk of this repository. Its tier asked for no review, so nobody read it before it entered, and you are asked for what its checks missed. Someone else wrote it.",
    );
    expect(brief).not.toContain("An earlier review");
  });

  it("leaves out what was taken for granted when nobody recorded any", () => {
    const brief = secondReadingBriefOf({ ...input, assumptions: [] });
    expect(brief).not.toContain("took for granted");
    expect(brief).not.toContain("\n\n\n\n");
  });

  it.each([MAX_SHOWN_PATCH_CHARS - 1, MAX_SHOWN_PATCH_CHARS])(
    "shows a patch of %d characters whole",
    (chars) => {
      const brief = briefWithPatchOf(chars);
      expect(brief).toContain(`one patch:\n\n${"x".repeat(chars)}\n\n`);
      expect(brief).not.toContain("was cut here");
    },
  );

  it("cuts a longer patch, and says how much is not shown and how to read it through git", () => {
    expect(briefWithPatchOf(MAX_SHOWN_PATCH_CHARS + 7)).toContain(
      `one patch:\n\n${"x".repeat(MAX_SHOWN_PATCH_CHARS)}\n[The patch was cut here, and 7 more characters of it are not shown. Read the rest with \`git log -p ${commit}\`.]\n\n`,
    );
  });

  it("says of a change that changed no file what its author claimed, and asks to check it", () => {
    const brief = briefWithPatchOf(0);
    expect(brief).toContain(
      "The change changed no file, so there is no patch. Its author said that the trunk already did what was asked: look for a part of the request that it did not do.",
    );
    expect(brief).not.toContain("as one patch");
  });
});
