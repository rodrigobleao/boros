import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { propose } from "../../improve/propose.ts";
import { answerInterview } from "../../interviews/interview.ts";
import { runUntilIdle } from "../../service/run.ts";
import { COMMAND, INTERVIEW, interviewToAsk } from "../../testing/asked-interviews.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { EVERY_RUNG } from "../../testing/past-limit.ts";
import { measured } from "../../testing/proposing.ts";
import { oneStep, open, plan, stream } from "../../testing/requests.ts";
import { type RunRequest, RunRequestSchema } from "../run-contract.ts";

const knownPlaces = {
  places: { "/caches/pnpm": "/volumes/fast/pnpm", "/caches/circle": null },
  recordOfPlaces: { "/caches/pnpm": "/data/known-places/pnpm.json" },
};

async function requestsOfStreamReviewed(): Promise<RunRequest[]> {
  const policy = PolicySchema.parse({ ...EVERY_RUNG, review: { fromTier: "T0" } });
  const app = testApplication({ policy, knownPlaces });
  await open(app, stream);
  await runUntilIdle(app);
  return app.world.requests;
}

async function requestsOfStreamThatNothingFinishes(): Promise<RunRequest[]> {
  const world = new FakeWorld();
  world.onRun = () => ({ kind: "failed", why: "it does not build" });
  const app = testApplication({ world, policy: EVERY_RUNG, knownPlaces });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return world.requests;
}

async function requestsOfProposer(): Promise<RunRequest[]> {
  const { app, project } = await measured({}, []);
  const before = app.world.requests.length;
  await propose({ ...app, knownPlaces }, project);
  return app.world.requests.slice(before);
}

async function requestsOfInterview(): Promise<RunRequest[]> {
  const { app } = interviewToAsk();
  const asking = { kind: "command", interview: INTERVIEW, command: COMMAND } as const;
  await answerInterview({ ...app, knownPlaces }, TEST_PROJECT, asking);
  return app.world.requests;
}

describe("what every run is kept from writing", () => {
  it("is what the installation protects, and the repository of the project, each once", async () => {
    const parts = testApplication({});
    const protectedPaths = ["/data/known-places", TEST_PROJECT.repository, "/repositories/blog.git"];
    const app = { ...parts, isolation: { ...parts.isolation, protectedPaths } };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(app.world.requests.map(({ isolation }) => isolation.protectedPaths)).toEqual([protectedPaths]);
  });
});

describe("the known places of the folders that a run may write", () => {
  it("are in the request of every kind of run that a workspace or a repository is opened to, beside the isolation", async () => {
    const asked = [
      ...(await requestsOfStreamReviewed()),
      ...(await requestsOfStreamThatNothingFinishes()),
      ...(await requestsOfProposer()),
      ...(await requestsOfInterview()),
    ];
    expect(new Set(asked.map(({ purpose }) => purpose))).toEqual(
      new Set(["plan", "implement", "review", "diagnose", "replan", "analyze", "propose", "interview"]),
    );
    for (const request of asked) {
      expect(request.knownPlaces, request.purpose).toEqual(knownPlaces);
      expect(request.isolation.protectedPaths).toContain(TEST_PROJECT.repository);
      expect(RunRequestSchema.parse(JSON.parse(JSON.stringify(request))).knownPlaces).toEqual(knownPlaces);
    }
  });
});
