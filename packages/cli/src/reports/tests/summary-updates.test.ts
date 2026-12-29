import { type InstallationRecord, type RefusedUpdate, summaryOf } from "@boros/application";
import { CommitIdSchema, InstantSchema } from "@boros/kernel";
import { expect, it } from "vitest";
import { summaryLines } from "../summary.ts";

const RUNNING = CommitIdSchema.parse("a".repeat(40));
const TRIED = CommitIdSchema.parse("b".repeat(40));
const SINCE = InstantSchema.parse(Date.UTC(2026, 11, 21));
const UNTIL = InstantSchema.parse(Date.UTC(2026, 11, 22));

function showUpdateRefusedAt(stage: RefusedUpdate["stage"], said: string): string[] {
  const refused: InstallationRecord = {
    kind: "updateRefused",
    running: RUNNING,
    tried: TRIED,
    stage,
    said,
    at: SINCE,
  };
  const lines = summaryLines(summaryOf([], SINCE, UNTIL, [], [refused]));
  const title = lines.indexOf("updates of boros that were refused:");
  return lines.slice(title + 1).filter((line) => line.startsWith("  "));
}

it("a summary shows an update refused by its rehearsal with what was said from its start, and never as the last of it", () => {
  const refusal =
    "  2026-12-21T00:00:00.000Z  commit bbbbbbbbbb was refused by its rehearsal of the gates, and aaaaaaaaaa went on running.";

  expect(
    showUpdateRefusedAt("rehearsal", 'The gate "tests" failed.\n\u001b[31mFAIL\u001b[39m a.test.ts'),
  ).toEqual([`${refusal} It said:`, '    The gate "tests" failed.', "    FAIL a.test.ts"]);
  expect(showUpdateRefusedAt("rehearsal", "")).toEqual([`${refusal} It said nothing.`]);
});

it("a summary shows a commit that was given up with boros put-back, and which one runs again", () => {
  expect(showUpdateRefusedAt("putBack", "")).toEqual([
    "  2026-12-21T00:00:00.000Z  commit bbbbbbbbbb was given up with boros put-back, to run aaaaaaaaaa again.",
  ]);
});

it("a summary shows a commit that was taken and did not prove itself, with what was wrong, and which one runs again", () => {
  const refusal =
    "  2026-12-21T00:00:00.000Z  commit bbbbbbbbbb was taken and did not prove itself, and aaaaaaaaaa runs again.";

  expect(
    showUpdateRefusedAt(
      "trial",
      "It ended 3 times before it proved itself.\n\u001b[31mno such module\u001b[39m",
    ),
  ).toEqual([`${refusal} It said:`, "    It ended 3 times before it proved itself.", "    no such module"]);
  expect(showUpdateRefusedAt("trial", "")).toEqual([`${refusal} It said nothing.`]);
});
