import { InstantSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { INTERVIEW_JSON_SCHEMA } from "../../requests/interview-json-schema.ts";
import {
  COMMAND,
  coveredAnswer,
  INTERVIEW,
  interviewToAsk,
  NOTHING_OPEN,
  SOURCE_FILE,
  START_OF_INTERVIEWS,
  STREAM_OF_INTERVIEWS,
  whatIsOpenIn,
} from "../../testing/asked-interviews.ts";
import { TEST_POLICY, TEST_PROJECT } from "../../testing/fakes.ts";
import { answersOfIssues, streamThatEntered } from "../../testing/interview-briefs.ts";
import { givenInterviewPoint, givenInterviewUnit } from "../../testing/interviews.ts";
import { interviewAnswerEntry, keepInterviewEntries } from "../../testing/kept-interviews.ts";
import { open, stream } from "../../testing/requests.ts";
import { lookAt } from "../../testing/stored.ts";

const KEPT_AT = InstantSchema.parse(START_OF_INTERVIEWS);

const INTERVIEWER = { runtime: "fake", model: "the-interviewer", effort: "high" } as const;

const withInterviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, interview: INTERVIEWER },
});

describe("a command that is asked about", () => {
  it("is answered by one run, and the answer is checked, shown and kept with what the run consumed", async () => {
    const { app, ask, asked, kept, troubles } = interviewToAsk({ policy: withInterviewer });
    const outcome = await ask();
    if (outcome.kind !== "answered") throw new Error(JSON.stringify(outcome));
    const { answer } = outcome;
    const { checked, shown, ...facts } = answer;
    expect(facts).toStrictEqual({
      kind: "answer",
      organization: "acme",
      project: "shop",
      interview: INTERVIEW,
      keptAt: KEPT_AT,
      commandAsTyped: COMMAND,
      commitRead: app.world.trunk,
      route: INTERVIEWER,
      research: { kind: "none" },
    });
    expect(checked).toMatchObject({
      pointsWithSourceNotFound: [],
      answer: { decided: [{ id: "d1", source: { kind: "code", path: SOURCE_FILE, line: 2 } }] },
    });
    expect(shown).toContain("  No research was made.\n");
    expect(shown).toContain(`  commit read: ${app.world.trunk}\n`);
    expect(shown).toContain("  answered by: fake the-interviewer high\n");
    expect(shown).toContain("  consumed: 1100 tokens, $0.01, in 1 run\n");
    expect(shown).not.toContain("expected to cost");

    const run = {
      kind: "run",
      organization: "acme",
      project: "shop",
      interview: INTERVIEW,
      keptAt: KEPT_AT,
      run: "interview-orders-1",
      usage: app.world.usage,
    };
    expect(await kept()).toEqual({ kind: "readable", answer, acceptance: { kind: "none" }, runs: [run] });
    expect(asked()).toHaveLength(1);
    expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
    expect(troubles.told).toEqual([]);
  });

  it("is asked of a run that only reads, in the repository of the project, with the limits of the policy", async () => {
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, environment: { SHOP: "open" } });
    const { app, ask, asked } = interviewToAsk({ policy: withInterviewer, project });
    const command = "\n  Sell maps,\r\n\tand \u0007atlases. ";
    await ask(command);
    const [request] = asked();
    if (request === undefined) throw new Error("No run was asked.");
    const { brief, isolation, ...told } = request;
    expect(told).toStrictEqual({
      run: { stream: STREAM_OF_INTERVIEWS, id: "interview-orders-1" },
      purpose: "interview",
      workspace: { stream: STREAM_OF_INTERVIEWS, path: "/repositories/shop.git" },
      step: 0,
      attempt: 1,
      route: INTERVIEWER,
      instructions: command,
      limits: {
        costUsd: TEST_POLICY.budget.runUsd,
        timeoutMs: TEST_POLICY.budget.runMinutes * 60_000,
      },
      environment: { SHOP: "open" },
      access: "read",
      answer: INTERVIEW_JSON_SCHEMA,
      knownPlaces: { places: {}, recordOfPlaces: {} },
    });
    expect(isolation).toEqual({ ...app.isolation, protectedPaths: ["/repositories/shop.git"] });
    expect(brief.followUp).toBeUndefined();
    expect(RunRequestSchema.safeParse(request).success).toBe(true);
  });

  it("is told beside the guide of the commit, the streams, and the issues that boros has read", async () => {
    const { app, ask, asked } = interviewToAsk();
    await open(app, stream, "Sell old atlases");
    const [issue] = answersOfIssues({ number: 7, title: "A globe for every room" }).values();
    if (issue === undefined) throw new Error("No issue was read.");
    const { commit, readAt, ...read } = issue;
    const look = lookAt("propose-issues-1-1", readAt, app.world.usage);
    await app.store.transaction(async (tx) => {
      await tx.append(streamThatEntered("first-maps", START_OF_INTERVIEWS, "Sell the first maps"));
      await tx.recordLook({ ...look, issues: { kind: "read", round: "issues-1", commit, issues: [read] } });
    });
    await ask();
    const opening = asked()[0]?.brief.opening ?? "";
    for (const told of [
      `the commit ${app.world.trunk} of the branch main`,
      "the file AGENTS.md as that commit has it",
      "Every price is in cents.",
      "- stream-1, under way: Sell old atlases",
      "- first-maps, merged: Sell the first maps",
      '- #7 "A globe for every room"',
      COMMAND,
      "Answer with how it would be.",
    ])
      expect(opening).toContain(told);
  });

  it("has its points kept in the order of what it costs to change them", async () => {
    const { ask, answerInTurn } = interviewToAsk();
    const changes = ["cheap", "one-way", "costly", "one-way"] as const;
    answerInTurn(
      coveredAnswer({
        decided: changes.map((change) => givenInterviewPoint({ change })),
        units: [givenInterviewUnit({ holds: ["b1", "d1", "d2", "d3", "d4"] })],
      }),
    );
    const outcome = await ask();
    const decided = outcome.kind === "answered" ? outcome.answer.checked.answer.decided : [];
    expect(decided.map(({ id, change }) => [id, change])).toEqual([
      ["d2", "one-way"],
      ["d4", "one-way"],
      ["d3", "costly"],
      ["d1", "cheap"],
    ]);
  });

  it("has the cost of its units guessed from the merged streams of the project, and kept", async () => {
    const { app, ask, kept } = interviewToAsk();
    const histories = [1, 2, 3, 4, 9].map((dollars) =>
      streamThatEntered(`maps-${dollars}`, START_OF_INTERVIEWS).map((event) =>
        event.body.type === "RunSucceeded"
          ? {
              ...event,
              body: { ...event.body, usage: { ...event.body.usage, costMicroUsd: dollars * 1_000_000 } },
            }
          : event,
      ),
    );
    await app.store.transaction((tx) => tx.append(histories.flat()));
    await ask();
    const expectedCost = { costMicroUsd: 3_000_000, mergedStreams: 5 };
    expect(await kept()).toMatchObject({ kind: "readable", answer: { expectedCost } });
    expect(await ask()).toMatchObject({
      answer: { shown: expect.stringContaining("  A guess: $3.00 for 1 unit.\n") },
    });
  });
});

describe("a command that is asked about again, under the same id", () => {
  it("gets the answer that is kept, and starts nothing", async () => {
    const { ask, asked, clock, trunkReads } = interviewToAsk();
    const first = await ask();
    clock.advance(5_000);
    expect(await ask("Sell nothing at all.")).toEqual(first);
    expect(asked()).toHaveLength(1);
    expect(trunkReads()).toBe(1);
  });

  it("gets a reason, and starts nothing, when the answer that is kept cannot be read", async () => {
    const { app, ask, asked, trunkReads } = interviewToAsk();
    await keepInterviewEntries(app.store, interviewAnswerEntry({ route: { runtime: "" } }));
    expect(await ask()).toEqual({
      kind: "unanswered",
      why: "An answer is kept under this id, and this boros cannot read it. Nothing was asked again.",
    });
    expect(asked()).toEqual([]);
    expect(trunkReads()).toBe(0);
  });
});
