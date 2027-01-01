import { GateNameSchema, OrganizationIdSchema, ProjectIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  PROJECT_CHECKED_ONCE_WHOLE,
} from "../../testing/checked-projects.ts";
import { first, kindsInLogOf, second, third } from "../../testing/entry-line.ts";
import { statusOf, until } from "../../testing/requests.ts";
import {
  askThirdFirstAndSecond,
  commitSent,
  giveCommand,
  lastRoundAskedBy,
  readLine,
  recordRoundSent,
  roundsAskedBy,
  SHOP,
  streamsWaiting,
} from "../../testing/rounds-asked.ts";
import { spoil } from "../../testing/unreadable.ts";
import { sayUrgency } from "../../testing/urgency.ts";

describe("the rounds of a project that wait to be sent", () => {
  it.each([
    { of: "a step", project: PROJECT_CHECKED_AFTER_EVERY_STEP, purpose: "step" },
    { of: "a whole change", project: PROJECT_CHECKED_ONCE_WHOLE, purpose: "change" },
  ])(
    "are those of $of in the order they were asked, each named by its effect, when no log says that one was sent",
    async ({ project, purpose }) => {
      const { app } = await askThirdFirstAndSecond(project);
      expect(await kindsInLogOf(app, third)).not.toContain("ChecksSent");
      const round = async (stream: typeof first) => (await lastRoundAskedBy(app, stream)).id;
      expect(await readLine(app)).toEqual({
        waiting: [
          { round: await round(third), stream: third, purpose, isStreamUrgent: false },
          { round: await round(first), stream: first, purpose, isStreamUrgent: false },
          { round: await round(second), stream: second, purpose, isStreamUrgent: false },
        ],
        sent: [],
      });
    },
  );

  it("have the one of an urgent stream first though it was asked last, and in its old place once the urgency is taken back", async () => {
    const { app } = await askThirdFirstAndSecond();
    await sayUrgency(app, second, true);
    const { waiting } = await readLine(app);
    expect(waiting.map(({ stream, isStreamUrgent }) => [stream, isStreamUrgent])).toEqual([
      [second, true],
      [third, false],
      [first, false],
    ]);

    await sayUrgency(app, second, false);
    expect(await streamsWaiting(app)).toEqual([third, first, second]);
  });

  it("leave out one whose stream was cancelled at once, though its effect is pending", async () => {
    const { app } = await askThirdFirstAndSecond();
    await giveCommand(app, third, { type: "CancelStream" });
    expect(await roundsAskedBy(app, third)).toHaveLength(1);
    expect(await streamsWaiting(app)).toEqual([first, second]);
  });

  it("have the new one alone of a stream that was taken up again, behind the ones asked before it", async () => {
    const { app } = await askThirdFirstAndSecond();
    await giveCommand(app, third, { type: "CancelStream" });
    await giveCommand(app, third, { type: "ResumeStream" });
    const [old, asked, ...others] = await roundsAskedBy(app, third);
    expect(others).toEqual([]);
    expect(asked?.ask).not.toBe(old?.ask);
    expect(await streamsWaiting(app)).toEqual([first, second, third]);
    expect((await readLine(app)).waiting.at(-1)?.round).toBe(asked?.id);
  });

  it("leave out one whose stream went on to other work, though its effect is pending", async () => {
    const { app } = await askThirdFirstAndSecond(PROJECT_CHECKED_AFTER_EVERY_STEP);
    const { ask } = await lastRoundAskedBy(app, third);
    const refused = { kind: "failed", gate: GateNameSchema.parse("lint"), detail: "1 error" } as const;
    const outcome = { ...refused, certain: true } as const;
    await giveCommand(app, third, { type: "ReportGates", ask, outcome });
    expect((await statusOf(app, third)).status).not.toBe("verifying");
    expect(await roundsAskedBy(app, third)).toHaveLength(1);
    expect(await streamsWaiting(app)).toEqual([first, second]);
  });

  it("leave out one whose log cannot be read, and keep the others", async () => {
    const { app } = await askThirdFirstAndSecond();
    await spoil(app.store, third);
    expect(await streamsWaiting(app)).toEqual([first, second]);
  });

  it.each([
    { where: "another project", origin: { ...SHOP, project: ProjectIdSchema.parse("site") } },
    {
      where: "a project of the same name in another organization",
      origin: { ...SHOP, organization: OrganizationIdSchema.parse("rival") },
    },
  ])("are not in the line of $where, nor is one that was sent", async ({ origin }) => {
    const { app } = await askThirdFirstAndSecond();
    await recordRoundSent(app, third, commitSent("a"));
    expect(await readLine(app, origin)).toEqual({ waiting: [], sent: [] });
  });
});

describe("the rounds of a project that were sent and are awaited", () => {
  it("are out of the line, each with its commit and the instant it was sent", async () => {
    const { app, clock } = await askThirdFirstAndSecond();
    const ofThird = await recordRoundSent(app, third, commitSent("a"));
    clock.advance(500);
    const ofFirst = await recordRoundSent(app, first, commitSent("b"));
    const { waiting, sent } = await readLine(app);
    expect(waiting.map(({ stream }) => stream)).toEqual([second]);
    expect(sent).toEqual([
      { round: ofThird, commit: commitSent("a"), sentAt: 1_000 },
      { round: ofFirst, commit: commitSent("b"), sentAt: 1_500 },
    ]);
  });

  it("have the last commit and the first instant of one that was sent more than once", async () => {
    const { app, clock } = await askThirdFirstAndSecond();
    const round = await recordRoundSent(app, third, commitSent("a"));
    clock.advance(500);
    await recordRoundSent(app, third, commitSent("b"));
    expect((await readLine(app)).sent).toEqual([{ round, commit: commitSent("b"), sentAt: 1_000 }]);
  });

  it("keep one while its effect is pending, also when its stream was cancelled or its log cannot be read", async () => {
    const { app } = await askThirdFirstAndSecond();
    const ofThird = await recordRoundSent(app, third, commitSent("a"));
    const ofFirst = await recordRoundSent(app, first, commitSent("b"));
    await giveCommand(app, third, { type: "CancelStream" });
    await spoil(app.store, first);
    const { waiting, sent } = await readLine(app);
    expect(waiting.map(({ stream }) => stream)).toEqual([second]);
    expect(sent.map(({ round }) => round)).toEqual([ofThird, ofFirst]);

    await app.store.transaction((tx) => tx.completeEffect(ofThird));
    expect((await readLine(app)).sent.map(({ round }) => round)).toEqual([ofFirst]);
  });

  it("have the one of an entry into the trunk once it is sent, which never waits in the line, urgent or not", async () => {
    const { app, checks } = await askThirdFirstAndSecond();
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    checks.answerQuestion(0);
    await checks.untilAsked(4);
    await until(async () => (await lastRoundAskedBy(app, third)).purpose === "integration");
    await sayUrgency(app, third, true);
    expect(await streamsWaiting(app)).toEqual([first, second]);
    expect((await readLine(app)).sent).toEqual([]);

    const round = await recordRoundSent(app, third, commitSent("c"));
    expect(await streamsWaiting(app)).toEqual([first, second]);
    expect((await readLine(app)).sent).toEqual([{ round, commit: commitSent("c"), sentAt: 1_000 }]);
  });
});
