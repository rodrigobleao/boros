import { MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PART_OF_BOROS_JSON_SCHEMA } from "../../agent/part-of-boros-answer.ts";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import {
  type FakeEnding,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";
import { DIAGNOSIS_JSON_SCHEMA, DiagnosisAnswerSchema } from "../diagnosis-answer.ts";

const diagnoser = { runtime: "fake", model: "the-diagnoser" };
const strongest = { runtime: "fake", model: "the-strongest" };

const done: FakeEnding = { kind: "succeeded", summary: "done" };
const gaveUp: FakeEnding = { kind: "failed", why: "it does not build" };

const openings = (app: TestApplication) =>
  app.world.opened.filter((line) => !line.startsWith("export")).map((line) => line.split(" ")[0]);

describe("what a diagnosis is told was tried", () => {
  it("is the attempts at that step alone, and only the ones since the stream was last planned", async () => {
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      routes: { ...TEST_POLICY.routes, diagnose: diagnoser },
    });
    const app = testApplication({ policy });
    // The first step passes at its second attempt. Nobody can do the second, as it was asked or as it is planned again.
    app.world.onRun = (request) => (request.step === 0 && request.attempt === 2 ? done : gaveUp);
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    const [first, second] = app.world.requests.filter((request) => request.purpose === "diagnose");
    const tried = [
      "",
      "What was tried:",
      "- Attempt 1, by fake: it stopped and said: it does not build",
      "- Attempt 2, by fake: it stopped and said: it does not build",
      "",
      // The last attempt is told in that list, with what it said, and is not told a second time.
      "The work of the last attempt is in this folder",
    ].join("\n");
    expect(first?.brief.opening).toContain("Step 2 of 2: Add the endpoint\nExpose the books.");
    expect(first?.brief.opening).toContain(tried);
    expect(second?.brief.opening).toContain("Step 2 of 2: Do the work\nDo what was asked.");
    expect(second?.brief.opening).toContain(tried);
  });
});

describe("a diagnosis and a new plan of what is left", () => {
  it("are held to the limits of the policy, and to what a run of the project may touch and is given", async () => {
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      maxAttemptsPerStep: 1,
      budget: { runUsd: 3, runMinutes: 7 },
      routes: { ...TEST_POLICY.routes, diagnose: diagnoser },
    });
    const project = ProjectConfigSchema.parse({
      ...TEST_PROJECT,
      environment: { STORE_DIR: "/caches/shop" },
    });
    const app = testApplication({ policy, project });
    app.world.onRun = () => gaveUp;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const asked = app.world.requests.filter(({ purpose }) => purpose === "diagnose" || purpose === "replan");
    expect(asked.map((request) => request.purpose)).toEqual(["diagnose", "replan", "diagnose"]);
    for (const request of asked) {
      expect(request.limits).toEqual({ costUsd: 3, timeoutMs: 7 * MS_PER_MINUTE });
      expect(request.environment).toEqual({ STORE_DIR: "/caches/shop" });
      expect(request.isolation.protectedPaths).toEqual(["/repositories/shop.git"]);
      expect(request.access).toBe("read");
      // What is asked is a request as every runtime takes one, whatever process carries it out.
      expect(RunRequestSchema.parse(request)).toEqual(request);
    }
  });

  it("holds the answer of a diagnosis to a cause, what shows it and an advice, each said in words", async () => {
    expect(DIAGNOSIS_JSON_SCHEMA).toEqual({
      type: "object",
      properties: {
        cause: {
          type: "string",
          description: "Why the step keeps failing, in a sentence or two. At most 600 characters",
        },
        evidence: {
          type: "string",
          description:
            "What shows it: the lines you read, or a command you ran and the end of what it printed. At most 2000 characters",
        },
        advice: {
          type: "string",
          description:
            "What whoever tries the step next should do differently, in a few sentences. At most 1000 characters",
        },
        partOfBoros: PART_OF_BOROS_JSON_SCHEMA,
      },
      required: ["cause", "evidence", "advice"],
      additionalProperties: false,
    });
    const answer = { cause: "c", evidence: "e", advice: "a" };
    expect(DiagnosisAnswerSchema.safeParse(answer).success).toBe(true);
    for (const part of ["cause", "evidence", "advice"]) {
      expect(DiagnosisAnswerSchema.safeParse({ ...answer, [part]: "" }).success, part).toBe(false);
    }
  });
});

describe("a rescue that starts the step again", () => {
  it("goes on in the workspace it was working in when its run was put off, and does not start over twice", async () => {
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      maxAttemptsPerStep: 1,
      routes: { ...TEST_POLICY.routes, rescue: strongest },
    });
    const clock = handClock();
    const app = testApplication({ policy, clock });
    let rescues = 0;
    app.world.remembers = false;
    app.world.onRun = (request) => {
      if (request.route.model !== "the-strongest") return gaveUp;
      return ++rescues === 1 ? { kind: "postponed", why: "out of quota" } : done;
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "ready",
      interrupted: true,
      startsClean: true,
    });
    expect(openings(app)).toEqual(["prepare", "prepare"]);

    clock.advance(10 * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect(openings(app)).toEqual(["prepare", "prepare", "reopen"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
