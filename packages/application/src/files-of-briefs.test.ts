import {
  MAX_PART_OF_BOROS_NAME_CHARS,
  MAX_PART_OF_BOROS_PATH_CHARS,
  MAX_PART_OF_BOROS_PATHS,
  type PartOfBoros,
  PartOfBorosSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { FILES_OF_EACH_BRIEF } from "./files-of-briefs.ts";
import { runUntilIdle } from "./run.ts";
import { NO_REPLAN_POLICY, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "./testing/requests.ts";

const stepText = (name: string) => `packages/cli/skills/${name}.md`;
const inApplication = (...names: readonly string[]) =>
  names.map((name) => `packages/application/src/${name}.ts`);

const inKernel = (name: string) => `packages/kernel/src/work/${name}.ts`;

const ASK_FOR_PART_OF_BOROS = [
  ...inApplication("part-of-boros-answer", "files-of-briefs"),
  inKernel("part-of-boros"),
];

const TELL_EARLIER_TRIES = inApplication(
  "earlier-tries-told",
  "failures-told",
  "findings-told",
  "past-limit-told",
  "refused-once-committed",
  "who-ran",
  "ask-runtime",
);

const ROWS: readonly (readonly [string, readonly string[]])[] = [
  [
    "review",
    [
      stepText("review"),
      ...inApplication("carry-out-review", "review-brief", "part-told", "comment-rule", "design-notes"),
      ...inApplication("findings-told", "run-contract"),
      inKernel("run"),
      ...ASK_FOR_PART_OF_BOROS,
      ...inApplication("ask-runtime"),
    ],
  ],
  [
    "implement",
    [
      stepText("implement"),
      ...inApplication("carry-out-run", "brief", "design-notes", "done-by-boros", "remote-checks-told"),
      ...inApplication("diagnosis-told", "carry-out-gates", "marks-told", "run-answer"),
      ...ASK_FOR_PART_OF_BOROS,
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "plan",
    [
      stepText("plan"),
      ...inApplication("carry-out-planning", "plan-brief", "brief", "comment-rule", "design-notes"),
      ...inApplication("done-by-boros", "run-times", "run-times-told", "plan-answer"),
      inKernel("plan"),
      ...inApplication("text", "ask-runtime"),
    ],
  ],
  [
    "replan",
    [
      stepText("plan"),
      ...inApplication("carry-out-replanning", "replan-brief", "plan-brief", "brief", "comment-rule"),
      ...inApplication("done-by-boros", "run-times", "run-times-told", "diagnosis-told", "plan-answer"),
      inKernel("plan"),
      ...inApplication("text"),
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "diagnose",
    [
      stepText("diagnose"),
      ...inApplication("carry-out-diagnosis", "diagnose-brief", "brief", "diagnosis-answer"),
      inKernel("run"),
      ...ASK_FOR_PART_OF_BOROS,
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "analyze",
    [
      ...inApplication("carry-out-analysis", "analyst-brief", "analyst-answer"),
      ...inApplication("ladder-end-brief", "ladder-end-answer", "analyzed-work", "rounds"),
      ...inApplication("replan-brief", "diagnose-brief", "text"),
      inKernel("decide-analyst"),
      inKernel("decision"),
      inKernel("plan"),
      ...TELL_EARLIER_TRIES,
    ],
  ],
  [
    "propose",
    [
      stepText("propose"),
      ...inApplication("propose", "proposal", "evidence", "evidence-fact", "evidence-ladder"),
      ...inApplication("evidence-long", "evidence-room", "text", "ask-runtime"),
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
    ["the file that writes it", "packages/application/src/brief.ts", "implement"],
    ["the file of the answer of a run", "packages/application/src/run-answer.ts", "implement"],
    ["a file of the answer that it asks for", "packages/application/src/diagnosis-answer.ts", "diagnose"],
    ["the file that lists the briefs in its answer", "packages/application/src/files-of-briefs.ts", "review"],
    ["the file of the kinds that its answer may name", inKernel("part-of-boros"), "review"],
    ["the file of a limit that it tells", inKernel("plan"), "plan"],
    ["a file of the kernel", inKernel("decide-analyst"), "analyze"],
    ["its file, written from the folder itself", "./packages/application/src/replan-brief.ts", "replan"],
    ["the file that writes its other question", "packages/application/src/ladder-end-brief.ts", "analyze"],
    ["a file that makes other briefs too", "packages/application/src/comment-rule.ts", "review"],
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
    ["rule", "packages/application/src/comment-rule.ts"],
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
