import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../../testing/fakes.ts";
import { TEXT_WITH_KEY, TEXT_WITH_MARK } from "../../testing/printed-keys.ts";
import {
  answerTwice,
  isSecondQuestion,
  issuesUnderReading,
  START_OF_READINGS,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import {
  BOTH_RUNS,
  CHARS_OF_FIRST,
  firstIssueTooLong,
  LONGEST_THAT_FITS,
  REFERENCE,
  ROUND,
  requests,
  SHORTER,
  TOO_LONG,
  withoutRequest,
} from "../../testing/requests-too-long.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { readOpenIssues } from "../issues-reading.ts";

const OWN = { runtime: "fake", model: "the-reader" };
const WHILE_HELD = { runtime: "fake", model: "the-stand-in" };
const POLICY_OF_TWO_ROUTES = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, propose: { ...OWN, whileHeld: WHILE_HELD } },
});

describe("a reader of issues whose request was too long", () => {
  it.each([
    ["with the reference that is added to it", LONGEST_THAT_FITS],
    ["with the reference in it", `${LONGEST_THAT_FITS}${REFERENCE}`],
  ])("completes its answer with a second one of exactly the limit, %s", async (_what, request) => {
    const { read, answerOf, runs } = firstIssueTooLong(requests({ 1: request }));
    expect(await read()).toEqual({ problems: [] });
    expect((await answerOf(1))?.answer).toStrictEqual(
      worthDoing({ request: `${LONGEST_THAT_FITS}${REFERENCE}` }),
    );
    expect(runs()).toEqual(BOTH_RUNS);
  });

  it("has the keys of the second one replaced", async () => {
    const { read, answerOf } = firstIssueTooLong(requests({ 1: `${SHORTER}\n${TEXT_WITH_KEY}` }));
    await read();
    expect((await answerOf(1))?.answer).toMatchObject({
      request: `${SHORTER}\n${TEXT_WITH_MARK}${REFERENCE}`,
    });
  });

  it("is asked together for the requests of a run, and each is judged alone", async () => {
    const under = issuesUnderReading({ issues: 3 });
    const suggestion = { better: "Sell maps.", why: "They sell." };
    const first = [
      { number: 1, answer: worthDoing({ request: TOO_LONG, comesAfter: [2] }), suggestion },
      { number: 2, answer: worthDoing({ request: `x${TOO_LONG}` }) },
      { number: 3, answer: { kind: "same_as", issue: 1 } },
    ];
    under.app.world.onPropose = (request) =>
      isSecondQuestion(request)
        ? requests({ 1: SHORTER, 2: `y${LONGEST_THAT_FITS}`, 3: SHORTER })
        : { issues: first };
    expect(await under.read()).toEqual({ problems: [] });
    expect(under.numbersAsked()).toEqual([
      [1, 2, 3],
      [1, 2],
    ]);
    expect(await under.answerOf(1)).toMatchObject({
      answer: worthDoing({ request: `${SHORTER}${REFERENCE}`, comesAfter: [2] }),
      suggestion,
    });
    expect((await under.answerOf(2))?.answer).toStrictEqual(withoutRequest(CHARS_OF_FIRST + 1));
    expect((await under.answerOf(3))?.answer).toEqual({ kind: "same_as", issue: 1 });
  });

  it("changes no request that fitted at first, also when the second answer names its issue", async () => {
    const under = issuesUnderReading({ issues: 2 });
    const first = { 1: worthDoing({ request: TOO_LONG }), 2: worthDoing({ request: "Sell maps." }) };
    answerTwice(under, first, () => requests({ 1: SHORTER, 2: SHORTER }));
    await under.read();
    expect((await under.answerOf(1))?.answer).toMatchObject({ request: `${SHORTER}${REFERENCE}` });
    expect((await under.answerOf(2))?.answer).toMatchObject({ request: "Sell maps.\n\nRefs #2" });
  });

  it("is told how long each request was, the target and the limit, and answers with requests alone", async () => {
    const under = issuesUnderReading({ issues: 2 });
    const tooLong = worthDoing({ request: TOO_LONG });
    answerTwice(under, { 1: tooLong, 2: tooLong }, () => requests({}));
    await under.read();
    const asked = under.asked().at(-1);
    const told = [
      "Your request for the issue #1 had 8010 characters, the reference to the issue counted.",
      "Your request for the issue #2 had 8010 characters, the reference to the issue counted.",
      "That is too long, and everything else that was said of them stands. Write the request again for each issue named here, and answer with those requests alone. Aim at 2000 characters: passing that refuses nothing, and 8000 is the most, the reference counted. Leave out no condition of done: shorten everything else first. This is asked once: with a request that is too long again, the issue is left without one.",
    ].join("\n");
    expect(asked?.brief.followUp).toBe(told);
    expect(asked?.instructions).toBe(told);
    expect(asked?.answer).toEqual({
      type: "object",
      properties: {
        issues: {
          type: "array",
          description: "One entry for each issue whose request was too long",
          items: {
            type: "object",
            properties: {
              number: { type: "integer", description: "The number of the issue" },
              request: {
                type: "string",
                description:
                  "The issue written again as a request that boros can carry out, ending with the reference to the issue, as Refs #12. Aim at 2000 characters: passing that refuses nothing, and 8000 is the most, the reference counted",
              },
            },
            required: ["number", "request"],
            additionalProperties: false,
          },
        },
      },
      required: ["issues"],
      additionalProperties: false,
    });
  });

  it("is told all that it needs when its session was lost", async () => {
    const { read, asked, app } = firstIssueTooLong(requests({ 1: SHORTER }));
    const { trunk } = app.world;
    await read();
    const [first, second] = asked();
    const passages = second?.brief.opening.split("\n\n");
    expect(passages).toEqual([
      "Open issues of this project were read for its owner, and each issue below was found worth carrying out. What was found stands, but the request that was written for each was too long to be kept. Write those requests again, and nothing else. You may read and run anything here, and change nothing.",
      expect.stringContaining(`Read the code as the commit ${trunk} of the branch main has it`),
      first?.instructions,
      "This is what the reader of the issues was told. What it says of how to write a request holds here too:",
      app.skills.issues.trim(),
      second?.brief.followUp,
    ]);
    expect(second?.brief.followUp).toContain("everything else that was said of it stands");
  });
});

describe("the session that is asked for a shorter request", () => {
  it("is the one that answered, on its route and with what a reader may do", async () => {
    const { read, asked } = firstIssueTooLong(requests({ 1: SHORTER }), POLICY_OF_TWO_ROUTES);
    await read();
    const [first, second] = asked();
    expect(first?.session).toBeUndefined();
    expect(second).toMatchObject({ route: OWN, session: `session-of-${ROUND}-1` });
    expect(second).toMatchObject({
      purpose: first?.purpose,
      access: "read",
      workspace: first?.workspace,
      limits: first?.limits,
    });
  });

  it("is the one of the other route when that one answered", async () => {
    const under = issuesUnderReading({ issues: 1, policy: POLICY_OF_TWO_ROUTES });
    const until = InstantSchema.parse(START_OF_READINGS + MS_PER_MINUTE);
    under.app.world.onPropose = (request) => {
      if (isSecondQuestion(request)) return requests({ 1: SHORTER });
      if (request.route.model === OWN.model)
        return { kind: "postponed", why: "Out of quota.", until, model: OWN.model };
      return { issues: [{ number: 1, answer: worthDoing({ request: TOO_LONG }) }] };
    };
    expect(await under.read()).toEqual({ problems: [] });
    expect(under.asked().map(({ run, route, session }) => [run.id, route, session])).toEqual([
      [`${ROUND}-1`, OWN, undefined],
      [`${ROUND}-2`, WHILE_HELD, undefined],
      [`${ROUND}-again`, WHILE_HELD, `session-of-${ROUND}-2`],
    ]);
  });

  it("is a new one when the runtime named none", async () => {
    const { app, project, asked, answerOf } = firstIssueTooLong(requests({ 1: SHORTER }));
    const { world } = app;
    const runtime = {
      resume: world.resume,
      listLostStarts: world.listLostStarts,
      findKeptSession: world.findKeptSession,
      start: async (request: Parameters<typeof world.start>[0]) => {
        const { session: _session, ...report } = await world.start(request);
        return report;
      },
    };
    await readOpenIssues({ ...app, runtime }, project);
    expect(asked()).toHaveLength(2);
    expect(asked()[1]).not.toHaveProperty("session");
    expect((await answerOf(1))?.answer).toMatchObject({ request: `${SHORTER}${REFERENCE}` });
  });

  it("tells that its model is missing, as the first run does", async () => {
    const under = firstIssueTooLong({
      kind: "postponed",
      why: "Gone.",
      model: OWN.model,
      modelMissing: true,
    });
    const troubles = new RecordedTroubles();
    const app = { ...under.app, policy: POLICY_OF_TWO_ROUTES, troubles };
    await readOpenIssues(app, under.project);
    expect(troubles.ofModels).toEqual([
      { about: "the model the-reader of the runtime fake", wrong: [] },
      {
        about: "the model the-reader of the runtime fake",
        wrong: [expect.stringContaining("The model the-reader of the runtime fake does not exist")],
      },
    ]);
  });
});
