export const stepTextOfBrief = (name: string) => `packages/cli/skills/${name}.md`;
const inApplication = (...names: readonly string[]) =>
  names.map((name) => `packages/application/src/${name}.ts`);

export const fileOfKernel = (name: string) => `packages/kernel/src/${name}.ts`;

const ASK_FOR_PART_OF_BOROS = [
  ...inApplication("agent/part-of-boros-answer", "agent/files-of-briefs"),
  fileOfKernel("plan/part-of-boros"),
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

export const ROWS_OF_BRIEFS: readonly (readonly [string, readonly string[]])[] = [
  [
    "review",
    [
      stepTextOfBrief("review"),
      ...inApplication("review/carry-out-review", "review/review-brief", "briefs/part-told"),
      ...inApplication("review/change-since-approval-told", "briefs/comment-rule", "briefs/design-notes"),
      ...inApplication("briefs/findings-told", "briefs/past-limit-told", "agent/run-contract"),
      fileOfKernel("plan/run"),
      ...ASK_FOR_PART_OF_BOROS,
      ...inApplication("agent/ask-runtime"),
    ],
  ],
  [
    "implement",
    [
      stepTextOfBrief("implement"),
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
      stepTextOfBrief("plan"),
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
      fileOfKernel("plan/plan"),
      ...inApplication("shared/text", "agent/ask-runtime"),
    ],
  ],
  [
    "replan",
    [
      stepTextOfBrief("plan"),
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
      fileOfKernel("plan/plan"),
      ...inApplication("shared/text"),
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "diagnose",
    [
      stepTextOfBrief("diagnose"),
      ...inApplication(
        "recovery/carry-out-diagnosis",
        "recovery/diagnose-brief",
        "briefs/brief",
        "recovery/diagnosis-answer",
      ),
      fileOfKernel("plan/run"),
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
      fileOfKernel("decide/decide-analyst"),
      fileOfKernel("state/decision"),
      fileOfKernel("plan/plan"),
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "propose",
    [
      stepTextOfBrief("propose"),
      ...inApplication("improve/daily-reading", "rounds/rounds-of-asking"),
      ...inApplication("improve/reading-brief", "improve/reading-histories", "improve/reading-mends"),
      ...inApplication("improve/reading-answer", "rounds/trunk-told", "rounds/streams-told"),
      ...inApplication("reports/signal", "reports/reading"),
      ...inApplication("recovery/analyst-brief", "recovery/rounds", "recovery/diagnose-brief"),
      ...inApplication("briefs/failures-told", "briefs/past-limit-told", "log/who-ran"),
      ...inApplication("shared/text", "agent/ask-runtime"),
      fileOfKernel("state/decision"),
    ],
  ],
  [
    "read_issues",
    [
      stepTextOfBrief("issues"),
      ...inApplication("issues/issues-reading", "rounds/rounds-of-asking", "issues/issues-requests-again"),
      ...inApplication("issues/issues-brief", "issues/issues-counts", "issues/issues-answer"),
      ...inApplication("rounds/trunk-told", "rounds/streams-told", "reports/issue-answer"),
      fileOfKernel("plan/plan"),
      ...inApplication("shared/text", "agent/ask-runtime"),
    ],
  ],
  [
    "interview",
    [
      stepTextOfBrief("interview"),
      ...inApplication("rounds/interview-runs", "rounds/interview-brief", "rounds/earlier-answer-told"),
      ...inApplication("rounds/issues-told", "rounds/trunk-told", "rounds/streams-told"),
      ...inApplication(
        "briefs/comment-rule",
        "requests/interview-words-shown",
        "requests/interview-json-schema",
      ),
      ...inApplication(
        "requests/interview-improvement-json-schema",
        "requests/interview-answer",
        "requests/interview-fitting",
      ),
      ...inApplication("requests/interview-checks", "requests/interview-improvements"),
      fileOfKernel("plan/plan"),
      ...inApplication("shared/text", "agent/ask-runtime"),
    ],
  ],
];
