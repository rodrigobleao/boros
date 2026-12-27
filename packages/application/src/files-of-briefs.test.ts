import { type PartOfBoros, PartOfBorosSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { FILES_OF_EACH_BRIEF } from "./files-of-briefs.ts";
import { runUntilIdle } from "./run.ts";
import { NO_REPLAN_POLICY, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "./testing/requests.ts";

const GATE_FILE = "tools/verify/src/cli.ts";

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

const skill = (name: string) => `packages/cli/skills/${name}.md`;
const inApplication = (...names: readonly string[]) =>
  names.map((name) => `packages/application/src/${name}.ts`);

const REVIEW: PartOfBoros = {
  kind: "brief",
  name: "review",
  paths: [
    skill("review"),
    ...inApplication("carry-out-review", "review-brief", "comment-rule", "design-notes", "findings-told"),
    ...inApplication("run-contract", "part-of-boros-answer"),
  ],
};
const IMPLEMENT: PartOfBoros = {
  kind: "brief",
  name: "implement",
  paths: [
    skill("implement"),
    ...inApplication("carry-out-run", "brief", "design-notes", "done-by-boros", "findings-told"),
    ...inApplication("run-answer", "part-of-boros-answer"),
  ],
};
const PLAN: PartOfBoros = {
  kind: "brief",
  name: "plan",
  paths: [
    skill("plan"),
    ...inApplication("carry-out-planning", "plan-brief", "brief", "comment-rule", "design-notes"),
    ...inApplication("done-by-boros", "run-contract"),
  ],
};
const REPLAN: PartOfBoros = {
  kind: "brief",
  name: "replan",
  paths: [
    skill("plan"),
    ...inApplication("carry-out-replanning", "replan-brief", "plan-brief", "brief", "comment-rule"),
    ...inApplication("done-by-boros", "findings-told", "run-contract"),
  ],
};
const DIAGNOSE: PartOfBoros = {
  kind: "brief",
  name: "diagnose",
  paths: [
    skill("diagnose"),
    ...inApplication("carry-out-diagnosis", "diagnose-brief", "brief", "findings-told"),
    ...inApplication("diagnosis-answer", "part-of-boros-answer"),
  ],
};
const PROPOSE: PartOfBoros = {
  kind: "brief",
  name: "propose",
  paths: [
    skill("propose"),
    ...inApplication("propose", "proposal", "evidence", "evidence-fact", "evidence-ladder"),
    ...inApplication("evidence-long", "evidence-room"),
  ],
};

describe("a brief that is named as the part of boros at fault", () => {
  it.each([REVIEW, IMPLEMENT, PLAN, REPLAN, DIAGNOSE, PROPOSE])(
    "is recorded with all the files that make it: $name",
    async (brief) => {
      expect(await partRecordedFor("brief", brief.name)).toEqual(brief);
    },
  );

  it("is one of those, and no other kind of work has a brief", () => {
    const named = [REVIEW, IMPLEMENT, PLAN, REPLAN, DIAGNOSE, PROPOSE].map(({ name }) => name);
    expect(Object.keys(FILES_OF_EACH_BRIEF)).toEqual(named);
  });

  it.each([
    ["its step text", skill("review"), REVIEW],
    ["the file that writes it", "packages/application/src/brief.ts", IMPLEMENT],
    ["a file of the answer that it asks for", "packages/application/src/diagnosis-answer.ts", DIAGNOSE],
    ["its file, written from the folder itself", "./packages/application/src/replan-brief.ts", REPLAN],
    ["a file that makes other briefs too", "packages/application/src/comment-rule.ts", REVIEW],
    ["the step text of two briefs", skill("plan"), PLAN],
  ])("is recorded whole when it is named by %s", async (_what, file, brief) => {
    expect(await partRecordedFor("brief", file)).toEqual(brief);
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

  it("keeps a path as long as a path may be, and none that is one longer, with its name cut to size", async () => {
    const [longest, tooLong] = ["a".repeat(400), "a".repeat(401)];
    const name = `${"a".repeat(114)} [cut]`;
    expect(await partRecordedFor("gate", longest)).toEqual({ kind: "gate", name, paths: [longest] });
    expect(await partRecordedFor("gate", tooLong)).toEqual({ kind: "gate", name, paths: [] });
  });
});
