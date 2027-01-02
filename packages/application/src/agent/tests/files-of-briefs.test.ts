import { MAX_PART_OF_BOROS_PATHS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { FILES_OF_EACH_BRIEF } from "../files-of-briefs.ts";

const stepText = (name: string) => `packages/cli/skills/${name}.md`;
const inApplication = (...names: readonly string[]) =>
  names.map((name) => `packages/application/src/${name}.ts`);

const inKernel = (name: string) => `packages/kernel/src/${name}.ts`;

const ASK_FOR_PART_OF_BOROS = [
  ...inApplication("agent/part-of-boros-answer", "agent/files-of-briefs"),
  inKernel("plan/part-of-boros"),
];

const TELL_EARLIER_TRIES = inApplication(
  "briefs/earlier-tries-told",
  "briefs/failures-told",
  "briefs/findings-told",
  "briefs/past-limit-told",
  "briefs/refused-once-committed",
  "log/who-ran",
  "agent/ask-runtime",
);

const ROWS: readonly (readonly [string, readonly string[]])[] = [
  [
    "review",
    [
      stepText("review"),
      ...inApplication("review/carry-out-review", "review/review-brief", "briefs/part-told"),
      ...inApplication("review/change-since-approval-told", "briefs/comment-rule", "briefs/design-notes"),
      ...inApplication("briefs/findings-told", "briefs/past-limit-told", "agent/run-contract"),
      inKernel("plan/run"),
      ...ASK_FOR_PART_OF_BOROS,
      ...inApplication("agent/ask-runtime"),
    ],
  ],
  [
    "implement",
    [
      stepText("implement"),
      ...inApplication(
        "runs/carry-out-run",
        "briefs/brief",
        "briefs/design-notes",
        "briefs/done-by-boros",
        "briefs/remote-checks-told",
      ),
      ...inApplication(
        "briefs/diagnosis-told",
        "gates/carry-out-gates",
        "briefs/marks-told",
        "runs/run-answer",
      ),
      ...ASK_FOR_PART_OF_BOROS,
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "plan",
    [
      stepText("plan"),
      ...inApplication(
        "planning/carry-out-planning",
        "planning/plan-brief",
        "briefs/brief",
        "briefs/comment-rule",
        "briefs/design-notes",
      ),
      ...inApplication(
        "briefs/done-by-boros",
        "briefs/past-limit-told",
        "agent/run-times",
        "briefs/run-times-told",
        "planning/plan-answer",
      ),
      inKernel("plan/plan"),
      ...inApplication("shared/text", "agent/ask-runtime"),
    ],
  ],
  [
    "replan",
    [
      stepText("plan"),
      ...inApplication(
        "recovery/carry-out-replanning",
        "recovery/replan-brief",
        "planning/plan-brief",
        "briefs/brief",
        "briefs/comment-rule",
      ),
      ...inApplication(
        "briefs/done-by-boros",
        "agent/run-times",
        "briefs/run-times-told",
        "briefs/diagnosis-told",
        "planning/plan-answer",
      ),
      inKernel("plan/plan"),
      ...inApplication("shared/text"),
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "diagnose",
    [
      stepText("diagnose"),
      ...inApplication(
        "recovery/carry-out-diagnosis",
        "recovery/diagnose-brief",
        "briefs/brief",
        "recovery/diagnosis-answer",
      ),
      inKernel("plan/run"),
      ...ASK_FOR_PART_OF_BOROS,
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "analyze",
    [
      ...inApplication("recovery/carry-out-analysis", "recovery/analyst-brief", "recovery/analyst-answer"),
      ...inApplication(
        "recovery/ladder-end-brief",
        "recovery/ladder-end-answer",
        "recovery/analyzed-work",
        "recovery/rounds",
      ),
      ...inApplication("recovery/replan-brief", "recovery/diagnose-brief", "shared/text"),
      inKernel("decide/decide-analyst"),
      inKernel("state/decision"),
      inKernel("plan/plan"),
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "propose",
    [
      stepText("propose"),
      ...inApplication("improve/daily-reading", "rounds/rounds-of-asking"),
      ...inApplication("improve/reading-brief", "improve/reading-histories", "improve/reading-mends"),
      ...inApplication("improve/reading-answer", "rounds/trunk-told", "rounds/streams-told"),
      ...inApplication("readings/signal", "readings/reading"),
      ...inApplication("recovery/analyst-brief", "recovery/rounds", "recovery/diagnose-brief"),
      ...inApplication("briefs/failures-told", "briefs/past-limit-told", "log/who-ran"),
      ...inApplication("shared/text", "agent/ask-runtime"),
      inKernel("state/decision"),
    ],
  ],
  [
    "read_week",
    [
      stepText("week"),
      ...inApplication("weekly/weekly-reading", "rounds/rounds-of-asking", "weekly/week-brief"),
      ...inApplication("weekly/week-told", "weekly/week-days", "weekly/week-answer"),
      ...inApplication("weekly/stream-of-week", "weekly/stream-times", "readings/week-reading"),
      ...inApplication("readings/reading"),
      ...inApplication("improve/reading-histories", "improve/reading-mends", "improve/reading-answer"),
      ...inApplication("rounds/trunk-told", "rounds/streams-told"),
      ...inApplication("recovery/analyst-brief", "recovery/rounds", "recovery/diagnose-brief"),
      ...inApplication("briefs/failures-told", "briefs/past-limit-told", "log/who-ran"),
      ...inApplication("shared/text", "agent/ask-runtime"),
      inKernel("state/decision"),
    ],
  ],
  [
    "research",
    [
      stepText("research"),
      ...inApplication("weekly/week-research", "agent/research-answer", "agent/run-fetches"),
      "packages/kernel/src/plan/place.ts",
      ...inApplication("shared/text", "agent/ask-runtime"),
    ],
  ],
  [
    "read_issues",
    [
      stepText("issues"),
      ...inApplication("issues/issues-reading", "rounds/rounds-of-asking", "issues/issues-requests-again"),
      ...inApplication("issues/issues-brief", "issues/issues-counts", "issues/issues-answer"),
      ...inApplication("rounds/trunk-told", "rounds/streams-told", "reports/issue-answer"),
      inKernel("plan/plan"),
      ...inApplication("shared/text", "agent/ask-runtime"),
    ],
  ],
];

describe("the table of the files that write each brief", () => {
  it("has a row for each kind of work that boros asks an agent for, the review first", () => {
    expect(Object.entries(FILES_OF_EACH_BRIEF)).toEqual(ROWS);
  });

  it.each(Object.entries(FILES_OF_EACH_BRIEF))(
    "has a row that a part of boros can hold whole, with no file twice: %s",
    (_work, files) => {
      expect(files.length).toBeLessThanOrEqual(MAX_PART_OF_BOROS_PATHS);
      expect(new Set(files).size).toBe(files.length);
    },
  );
});
