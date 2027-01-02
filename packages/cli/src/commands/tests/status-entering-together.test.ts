import { ProjectConfigSchema } from "@boros/application";
import {
  directoryOf,
  handClock,
  keepByHand,
  letEnterTogether,
  oneStep,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "@boros/application/testing";
import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { COMMIT, stored, USAGE } from "../../testing/stored-events.ts";
import { overview } from "../commands.ts";

const [books, maps, prices, stock, post, news] = [
  StreamIdSchema.parse("books"),
  StreamIdSchema.parse("maps"),
  StreamIdSchema.parse("prices"),
  StreamIdSchema.parse("stock"),
  StreamIdSchema.parse("post"),
  StreamIdSchema.parse("news"),
];
const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const CONSUMED = "(1 session, 2.0k tokens, $0.12, 1m 5s)";

const UP_TO_TRUNK = [
  { type: "StreamPlanned", intent: "Sell books", plan: oneStep },
  { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } },
  { type: "RunSucceeded", step: 0, attempt: 1, usage: USAGE, summary: "done" },
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step: 0, commit: COMMIT },
  { type: "ChangeAssessed", head: COMMIT, tier: "T0", because: "only text", files: 1, lines: 1 },
];

async function leaveReadyToEnter(
  { store }: TestApplication,
  streams: readonly StreamId[],
  { project = TEST_PROJECT, andThen = [] }: { project?: typeof BLOG; andThen?: readonly object[] } = {},
): Promise<void> {
  const origin = { organization: project.organization, project: project.id };
  for (const stream of streams) {
    const events = [...UP_TO_TRUNK, ...andThen].map((body, index) =>
      stored(body, index + 1, { stream, ...origin }),
    );
    await store.transaction((tx) => tx.append(events));
  }
}

const openShop = (streamsEnteringTogether: number): TestApplication => ({
  ...testApplication({ clock: handClock(), policy: letEnterTogether(streamsEnteringTogether) }),
  projects: directoryOf(TEST_PROJECT, BLOG),
});

const inLine = (stream: StreamId, place: string, status = "integrating") =>
  `${stream}  ${status}, ${place}  ${CONSUMED}`;

describe("boros status, of the streams that enter the trunk together", () => {
  it("names after the position of each the others of its batch, and says nothing of it for those behind", async () => {
    const app = openShop(4);
    await leaveReadyToEnter(app, [maps]);
    await leaveReadyToEnter(app, [books], { andThen: [{ type: "StreamRebased", head: COMMIT }] });
    await leaveReadyToEnter(app, [prices, stock]);
    await keepByHand(app, { standing: [maps, books, prices] });
    expect(await overview(app)).toEqual([
      inLine(maps, "1 of 4 in the line to the trunk, entering together with books, prices"),
      inLine(books, "2 of 4 in the line to the trunk, entering together with maps, prices", "reverifying"),
      inLine(prices, "3 of 4 in the line to the trunk, entering together with maps, books"),
      inLine(stock, "4 of 4 in the line to the trunk"),
    ]);
  });

  it("still names the one that is merged already, as the log of the others will", async () => {
    const app = openShop(2);
    await leaveReadyToEnter(app, [maps], { andThen: [{ type: "StreamMerged", commit: COMMIT }] });
    await leaveReadyToEnter(app, [books]);
    await keepByHand(app, { stage: "entering", standing: [maps, books] });
    expect(await overview(app)).toEqual([
      `maps  merged at 0123456789  ${CONSUMED}`,
      inLine(books, "1 of 1 in the line to the trunk, entering together with maps"),
    ]);
  });

  it("names those of its own project alone, when two projects have a batch each", async () => {
    const app = openShop(2);
    await leaveReadyToEnter(app, [books, maps]);
    await leaveReadyToEnter(app, [post, news], { project: BLOG });
    await keepByHand(app, { stage: "closed", standing: [books, maps] });
    await keepByHand(app, { stage: "passed", standing: [post, news] }, BLOG);
    expect(await overview(app)).toEqual([
      inLine(books, "1 of 2 in the line to the trunk, entering together with maps"),
      inLine(maps, "2 of 2 in the line to the trunk, entering together with books"),
      inLine(post, "1 of 2 in the line to the trunk, entering together with news"),
      inLine(news, "2 of 2 in the line to the trunk, entering together with post"),
    ]);
  });

  it.each([
    { when: "one stands alone", number: 2, batch: { stage: "closed", standing: [books] } },
    { when: "their batch was refused", number: 2, batch: { alone: [books, maps], nextMayHave: 1 } },
    { when: "the policy lets one enter at a time", number: 1, batch: undefined },
  ] as const)("gives the line of today when $when", async ({ number, batch }) => {
    const app = openShop(number);
    await leaveReadyToEnter(app, [books, maps]);
    if (batch !== undefined) await keepByHand(app, batch);
    expect(await overview(app)).toEqual([
      inLine(books, "1 of 2 in the line to the trunk"),
      inLine(maps, "2 of 2 in the line to the trunk"),
    ]);
  });
});
