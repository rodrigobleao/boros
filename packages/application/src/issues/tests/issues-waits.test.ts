import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing, WaitGivenUp } from "../../agent/closing.ts";
import { TEST_POLICY } from "../../testing/fakes.ts";
import { issuesUnderReading, START_OF_READINGS } from "../../testing/readings-of-issues.ts";
import { until as waitUntilTrue } from "../../testing/requests.ts";
import { readOpenIssues } from "../issues-reading.ts";

const TOO_LARGE = {
  kind: "too_large",
  parts: ["Books", "Maps"].map((title) => ({ title, trueWhenDone: `${title} are sold.` })),
};

describe("a reader of issues whose role names another route while its own is held", () => {
  const OWN = { runtime: "fake", model: "the-reader" };
  const WHILE_HELD = { runtime: "fake", model: "the-stand-in" };
  const routes = { ...TEST_POLICY.routes, propose: { ...OWN, whileHeld: WHILE_HELD } };
  const policy = PolicySchema.parse({ ...TEST_POLICY, routes });

  it("is waited for until the first of its two routes takes work again, when both are held", async () => {
    const { app, read, asked, looks } = issuesUnderReading({ issues: 1, policy });
    const until = InstantSchema.parse(START_OF_READINGS + 3 * MS_PER_MINUTE);
    const later = InstantSchema.parse(until + MS_PER_MINUTE);
    app.world.onPropose = ({ route: { model } }) => ({
      kind: "postponed",
      why: "Out of quota.",
      model,
      until: model === OWN.model ? until : later,
    });
    await read();
    expect(asked().map(({ route }) => route)).toEqual([OWN, WHILE_HELD]);
    expect((await looks()).at(-1)?.issues).toMatchObject({ kind: "put_off", until });
  });

  it("is waited for until the instant that the last run of its round names, when no run before it named one", async () => {
    const { app, read, asked, looks, clock, answerWith } = issuesUnderReading({ issues: 1, policy });
    const held = { problems: ["The open issues were not read. Out of quota."] };
    const until = InstantSchema.parse(START_OF_READINGS + 3 * MS_PER_MINUTE);
    app.world.onPropose = ({ attempt, route: { model } }) => ({
      kind: "postponed",
      why: "Out of quota.",
      model,
      ...(attempt === 3 ? { until } : {}),
    });
    expect(await read()).toEqual(held);
    expect((await looks()).at(-1)?.issues).toBeUndefined();
    expect(await read()).toEqual(held);
    expect(asked().map(({ route }) => route)).toEqual([OWN, WHILE_HELD, OWN]);
    expect((await looks()).at(-1)?.issues).toMatchObject({ kind: "put_off", until });

    answerWith({ 1: TOO_LARGE });
    clock.advance(3 * MS_PER_MINUTE - 1);
    expect(await read()).toEqual(held);
    expect(asked()).toHaveLength(3);
    clock.advance(1);
    expect(await read()).toEqual({ problems: [] });
    expect(asked()).toHaveLength(4);
  });
});

describe("a boros that closes while it waits for a reader of issues", () => {
  it("gives the wait up, records and tells nothing of it, and the next one takes the answer of that run", async () => {
    const { app, project, read, asked, looks, answerOf } = issuesUnderReading({ issues: 1 });
    const answered = Promise.withResolvers<object>();
    app.world.onPropose = () => answered.promise;
    const closing = new Closing();
    const reading = readOpenIssues(giveUpLongWaitsOnClosing(app, closing), project);
    await waitUntilTrue(() => asked().length === 1);
    closing.beginClosing();
    await expect(reading).rejects.toBeInstanceOf(WaitGivenUp);
    expect((await looks()).map(({ issues }) => issues?.kind)).toEqual(["asked"]);

    answered.resolve({ issues: [{ number: 1, answer: TOO_LARGE }] });
    await waitUntilTrue(async () => (await app.world.list()).length === 0);
    expect(await read()).toEqual({ problems: [] });
    expect(asked()).toHaveLength(1);
    expect((await answerOf(1))?.answer).toEqual(TOO_LARGE);
  });
});
