import { OrganizationIdSchema, ProjectIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { first, second, third } from "../../testing/entry-line.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import {
  askThirdFirstAndSecond,
  commitSent,
  giveCommand,
  recordRoundSent,
} from "../../testing/rounds-asked.ts";
import { SENDS_IN_ORDER } from "../../testing/rounds-recorded.ts";
import { sayUrgency } from "../../testing/urgency.ts";
import { countRoundsAheadOfEachStream } from "../line-of-rounds.ts";

const SHOP = PROJECT_CHECKED_ONCE_WHOLE;

async function countAhead(app: TestApplication, project = SHOP) {
  return [...(await countRoundsAheadOfEachStream({ ...app, policy: SENDS_IN_ORDER }, project))];
}

describe("the rounds ahead of each stream whose round waits to be sent", () => {
  it("are those before it in the order they will be sent, an urgent stream first, and none for the first", async () => {
    const { app } = await askThirdFirstAndSecond();
    expect(await countAhead(app)).toEqual([
      [third, 0],
      [first, 1],
      [second, 2],
    ]);
    await sayUrgency(app, second, true);
    expect(await countAhead(app)).toEqual([
      [second, 0],
      [third, 1],
      [first, 2],
    ]);
  });

  it("are one fewer once one ahead is sent or its stream is cancelled, which then have no count", async () => {
    const { app } = await askThirdFirstAndSecond();
    await recordRoundSent(app, third, commitSent("a"));
    expect(await countAhead(app)).toEqual([
      [first, 0],
      [second, 1],
    ]);
    await giveCommand(app, first, { type: "CancelStream" });
    expect(await countAhead(app)).toEqual([[second, 0]]);
  });

  it.each([
    { where: "another project", project: { ...SHOP, id: ProjectIdSchema.parse("site") } },
    {
      where: "a project of the same name in another organization",
      project: { ...SHOP, organization: OrganizationIdSchema.parse("rival") },
    },
  ])("are not told in the line of $where", async ({ project }) => {
    const { app } = await askThirdFirstAndSecond();
    expect(await countAhead(app, project)).toEqual([]);
  });

  it("are not counted when the policy does not order the rounds, though none is said to be sent", async () => {
    const { app } = await askThirdFirstAndSecond();
    expect(app.policy.gates.sendChecksInOrder).toBeUndefined();
    expect([...(await countRoundsAheadOfEachStream(app, SHOP))]).toEqual([]);
  });
});
