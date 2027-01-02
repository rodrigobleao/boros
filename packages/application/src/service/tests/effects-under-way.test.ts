import { EffectIdSchema, EffectSchema, InstantSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { JobsOfCommit } from "../../gates/remote-checks.ts";
import type { PendingEffect } from "../../ports.ts";
import { tellOneJobWaitsBehindRunning } from "../../testing/checks.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { EffectsUnderWay } from "../effects-under-way.ts";

const origin = { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id };

const asked = (id: string, effect: object, stream = "books"): PendingEffect => ({
  id: EffectIdSchema.parse(id),
  stream: StreamIdSchema.parse(stream),
  origin,
  effect: EffectSchema.parse(effect),
});

const notice = asked("notice", { kind: "Announce", ending: "parked" });
const remote = asked("remote", { kind: "AwaitChecks", ask: 7, purpose: "integration" });
const lastGates = asked("last-gates", { kind: "RunGates", ask: 8, purpose: "entry" });
const remoteAgain = asked("remote-again", { kind: "AwaitChecks", ask: 9, purpose: "integration" });
const lastGatesAgain = asked("last-gates-again", { kind: "RunGates", ask: 10, purpose: "entry" });
const localGates = asked("local-gates", { kind: "RunGates", ask: 11, purpose: "integration" });
const runOfMaps = asked("maps", { kind: "RunGates", ask: 3, purpose: "step" }, "maps");

describe("the effects to carry out next", () => {
  it.each([
    {
      when: "both rounds before the trunk are asked",
      pending: [remote, lastGates],
      next: ["remote", "last-gates"],
    },
    {
      when: "they are asked in the other order",
      pending: [lastGates, remote],
      next: ["last-gates", "remote"],
    },
    { when: "a notice was asked before them", pending: [notice, remote, lastGates], next: ["notice"] },
    {
      when: "each was asked twice",
      pending: [remote, lastGates, remoteAgain, lastGatesAgain],
      next: ["remote", "last-gates"],
    },
    { when: "other gates follow the wait", pending: [remote, localGates], next: ["remote"] },
    { when: "another stream asks too", pending: [notice, runOfMaps, remote], next: ["notice", "maps"] },
  ])("are the first of each stream, or its two sides: $when", ({ pending, next }) => {
    const chosen = new EffectsUnderWay().chooseNextOfEachStream(pending, pending);
    expect(chosen.map(({ id }) => id)).toEqual(next);
  });

  it("leave out what is under way and all of its stream but the other side, until it ends", async () => {
    const underWay = new EffectsUnderWay();
    const ending = Promise.withResolvers<void>();
    const carried = underWay.keepUntilItEnds(remote, ending.promise);
    const chooseIds = (...pending: PendingEffect[]) =>
      underWay.chooseNextOfEachStream(pending, pending).map(({ id }) => id);

    expect(chooseIds(remote, lastGates, runOfMaps)).toEqual(["last-gates", "maps"]);
    expect(chooseIds(remoteAgain)).toEqual([]);
    expect(chooseIds(localGates)).toEqual([]);
    ending.resolve();
    await carried;
    expect(chooseIds(remoteAgain)).toEqual(["remote-again"]);
  });

  it.each(["judge", "judgeTrunk"] as const)(
    "lets the next work of its stream go on beside a dropped wait only while the remote is asked: %s",
    async (question) => {
      const underWay = new EffectsUnderWay();
      const answer = Promise.withResolvers<{ kind: "passed" }>();
      const askedAbout: unknown[] = [];
      const ask = async (...about: unknown[]) => {
        askedAbout.push(about);
        return answer.promise;
      };
      const app = testApplication({});
      const { checks } = underWay.watchQuestionsToRemote(
        { ...app, checks: { ...app.checks, [question]: ask } },
        remote,
      );
      void underWay.keepUntilItEnds(remote, new Promise(() => {}));
      const chooseIds = (...pending: PendingEffect[]) =>
        underWay.chooseNextOfEachStream([localGates], pending).map(({ id }) => id);

      expect(chooseIds(localGates)).toEqual([]);
      const isGivenUp = () => false;
      const answered = checks[question](TEST_PROJECT, FakeWorld.commit(1), isGivenUp);
      expect(askedAbout).toEqual([[TEST_PROJECT, FakeWorld.commit(1), isGivenUp]]);
      expect(chooseIds(localGates)).toEqual(["local-gates"]);
      expect(chooseIds(remote, localGates)).toEqual([]);
      answer.resolve({ kind: "passed" });
      expect(await answered).toEqual({ kind: "passed" });
      expect(chooseIds(localGates)).toEqual([]);
    },
  );

  it("hold back the next work of their stream while a dropped wait only asks what the jobs of a commit do", async () => {
    const underWay = new EffectsUnderWay();
    const app = testApplication({});
    const commit = FakeWorld.commit(1);
    const answer = Promise.withResolvers<JobsOfCommit>();
    const askedAbout: unknown[] = [];
    const readJobsOfCommit = async (...about: unknown[]) => {
      askedAbout.push(about);
      return answer.promise;
    };
    const { checks } = underWay.watchQuestionsToRemote(
      { ...app, checks: { ...app.checks, readJobsOfCommit } },
      remote,
    );
    void underWay.keepUntilItEnds(remote, new Promise(() => {}));

    const answered = checks.readJobsOfCommit(TEST_PROJECT, commit);
    expect(askedAbout).toEqual([[TEST_PROJECT, commit]]);
    expect(underWay.chooseNextOfEachStream([localGates], [localGates])).toEqual([]);
    const jobs = tellOneJobWaitsBehindRunning(commit);
    answer.resolve(jobs);
    expect(await answered).toEqual(jobs);
  });

  it("hold back the next work of their stream while a dropped wait only lists the checks run on a schedule", async () => {
    const underWay = new EffectsUnderWay();
    const app = testApplication({});
    const week = { names: ["nightly"], since: InstantSchema.parse(0), until: InstantSchema.parse(7) };
    const answer = Promise.withResolvers<[{ kind: "passed"; name: string }]>();
    const askedAbout: unknown[] = [];
    const listScheduledChecks = async (...about: unknown[]) => {
      askedAbout.push(about);
      return answer.promise;
    };
    const { checks } = underWay.watchQuestionsToRemote(
      { ...app, checks: { ...app.checks, listScheduledChecks } },
      remote,
    );
    void underWay.keepUntilItEnds(remote, new Promise(() => {}));

    const answered = checks.listScheduledChecks(TEST_PROJECT, week);
    expect(askedAbout).toEqual([[TEST_PROJECT, week]]);
    expect(underWay.chooseNextOfEachStream([localGates], [localGates])).toEqual([]);
    answer.resolve([{ kind: "passed", name: "nightly" }]);
    expect(await answered).toEqual([{ kind: "passed", name: "nightly" }]);
  });
});
