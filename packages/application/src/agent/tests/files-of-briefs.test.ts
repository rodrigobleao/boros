import {
  MAX_PART_OF_BOROS_NAME_CHARS,
  MAX_PART_OF_BOROS_PATH_CHARS,
  MAX_PART_OF_BOROS_PATHS,
  type PartOfBoros,
  PartOfBorosSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { NO_REPLAN_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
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
      ...inApplication("reports/signal", "reports/reading"),
      ...inApplication("recovery/analyst-brief", "recovery/rounds", "recovery/diagnose-brief"),
      ...inApplication("briefs/failures-told", "briefs/past-limit-told", "log/who-ran"),
      ...inApplication("shared/text", "agent/ask-runtime"),
      inKernel("state/decision"),
    ],
  ],
  [
    "read_issues",
    [
      stepText("issues"),
      ...inApplication("issues/issues-reading", "rounds/rounds-of-asking", "issues/issues-requests-again"),
      ...inApplication("issues/issues-brief", "issues/issues-counts", "issues/issues-answer"),
      ...inApplication("rounds/trunk-told", "rounds/streams-told", "reports/issue-answer"),
      ...["issues/work-of-issue", "plan/plan"].map(inKernel),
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

const GATE_FILE = "tools/verify/src/cli.ts";
const ROW_OF = new Map(ROWS);

async function partRecordedFor(kind: string, name: string): Promise<PartOfBoros> {
  const app = testApplication({ policy: NO_REPLAN_POLICY });
  const answer = { status: "blocked", summary: "The gate is wrong.", partOfBoros: { kind, name } };
  app.world.onRun = () => ({ kind: "answered", answer });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const report = (await historyOf(app, stream)).find(({ body }) => body.type === "RunFailed")?.body;
  if (report?.type !== "RunFailed") throw new Error("The report of the run was lost.");
  return PartOfBorosSchema.parse(report.partOfBoros);
}

describe("a brief that is named as the part of boros at fault", () => {
  it.each(ROWS)(
    "is recorded with all the files of its row, when named by its work: %s",
    async (work, paths) => {
      expect(await partRecordedFor("brief", work)).toEqual({ kind: "brief", name: work, paths });
    },
  );

  it.each([
    ["its step text", stepText("review"), "review"],
    ["the file that writes it", "packages/application/src/briefs/brief.ts", "implement"],
    ["the file of the answer of a run", "packages/application/src/runs/run-answer.ts", "implement"],
    [
      "a file of the answer that it asks for",
      "packages/application/src/recovery/diagnosis-answer.ts",
      "diagnose",
    ],
    [
      "the file that lists the briefs in its answer",
      "packages/application/src/agent/files-of-briefs.ts",
      "review",
    ],
    ["the file of the kinds that its answer may name", inKernel("plan/part-of-boros"), "review"],
    ["the file of a limit that it tells", inKernel("plan/plan"), "plan"],
    ["a file of the kernel", inKernel("decide/decide-analyst"), "analyze"],
    [
      "its file, written from the folder itself",
      "./packages/application/src/recovery/replan-brief.ts",
      "replan",
    ],
    [
      "the file that writes its other question",
      "packages/application/src/recovery/ladder-end-brief.ts",
      "analyze",
    ],
    ["a file that makes other briefs too", "packages/application/src/briefs/comment-rule.ts", "review"],
    ["the step text of two briefs", stepText("plan"), "plan"],
  ])("is recorded whole when it is named by %s", async (_what, file, work) => {
    expect(await partRecordedFor("brief", file)).toEqual({
      kind: "brief",
      name: work,
      paths: ROW_OF.get(work),
    });
  });

  it.each(["reviews", "constructor", "packages/application/src/scheduler.ts"])(
    "is recorded with that one path when it is no brief of boros: %s",
    async (name) => {
      expect(await partRecordedFor("brief", name)).toEqual({ kind: "brief", name, paths: [name] });
    },
  );
});

describe("a rule, a gate or a setup that is named as the part of boros at fault", () => {
  it.each([
    ["rule", "lint-rules/no-clock-bound.grit"],
    ["gate", GATE_FILE],
    ["setup", "package.json"],
    ["rule", "review"],
    ["rule", "packages/application/src/briefs/comment-rule.ts"],
  ])("is recorded with the one path that it was named by: %s %s", async (kind, name) => {
    expect(await partRecordedFor(kind, name)).toEqual({ kind, name, paths: [name] });
  });

  it("is recorded with the path as git writes it", async () => {
    expect(await partRecordedFor("rule", " ./lint-rules//no-clock-bound.grit\n")).toEqual({
      kind: "rule",
      name: "./lint-rules//no-clock-bound.grit",
      paths: ["lint-rules/no-clock-bound.grit"],
    });
  });

  it.each([
    ["absolute", "/opt/boros/AGENTS.md", "/opt/boros/AGENTS.md"],
    ["going up", "../boros/AGENTS.md", "../boros/AGENTS.md"],
    ["going up from inside", "docs/../../AGENTS.md", "docs/../../AGENTS.md"],
    ["empty", "", "not named"],
    ["blank", " \n ", "not named"],
    ["the root itself", ".", "."],
  ])("is recorded with no path when its name is %s", async (_what, name, recorded) => {
    expect(await partRecordedFor("gate", name)).toEqual({ kind: "gate", name: recorded, paths: [] });
  });

  it("has a name as long as a name may be, and one that is longer is cut to that size and marked", async () => {
    const longest = "a".repeat(MAX_PART_OF_BOROS_NAME_CHARS);
    const cut = `${"a".repeat(MAX_PART_OF_BOROS_NAME_CHARS - " [cut]".length)} [cut]`;
    expect(await partRecordedFor("gate", longest)).toMatchObject({ name: longest, paths: [longest] });
    expect(await partRecordedFor("gate", `${longest}a`)).toMatchObject({ name: cut, paths: [`${longest}a`] });
  });

  it("keeps a path as long as a path may be, and none that is one longer", async () => {
    const longest = "a".repeat(MAX_PART_OF_BOROS_PATH_CHARS);
    expect(await partRecordedFor("gate", longest)).toHaveProperty("paths", [longest]);
    expect(await partRecordedFor("gate", `${longest}a`)).toHaveProperty("paths", []);
  });
});
