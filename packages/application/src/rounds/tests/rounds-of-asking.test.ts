import { describe, expect, it } from "vitest";
import { z } from "zod";
import { looksRecordedIn } from "../../testing/daily-readings.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { askReaderOfWork } from "../rounds-of-asking.ts";

const asking = {
  question: {
    round: "songs-1",
    instructions: "Name a song.",
    opening: "Name a song of the shop.",
    answer: {
      type: "object",
      properties: { song: { type: "string" } },
      required: ["song"],
      additionalProperties: false,
    },
  },
  schema: z.object({ song: z.string() }),
  notRead: "No song was named.",
} as const;

async function askedOf(answer: object) {
  const app = testApplication({});
  app.world.onPropose = () => answer;
  const said = await askReaderOfWork(app, TEST_PROJECT, asking);
  return { said, looks: await looksRecordedIn(app) };
}

describe("what a reader of the work said", () => {
  it("is its answer and the run that gave it, which is left to whoever asked to record", async () => {
    const { said, looks } = await askedOf({ song: "Books for all" });
    expect(said).toMatchObject({
      kind: "answered",
      ran: { run: { id: "propose-songs-1-1" }, report: { ending: { kind: "answered" } } },
      answer: { song: "Books for all" },
    });
    expect(looks).toEqual([]);
  });

  it("is why it was not read when the answer is in no form that was asked, and its run is recorded", async () => {
    const { said, looks } = await askedOf({ poem: "Books for all" });
    expect(said).toMatchObject({
      kind: "not_read",
      problems: [expect.stringContaining("The reader ended without the findings that were asked.")],
    });
    expect(looks).toMatchObject([{ run: "propose-songs-1-1", opened: [] }]);
  });
});
