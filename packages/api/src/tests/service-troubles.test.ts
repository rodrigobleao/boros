import { ServiceSchema, subjectThatEnded, subjectThatMayWorkAgain } from "@boros/application";
import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Served, serve } from "../testing/served.ts";

const DISK = subjectThatMayWorkAgain("the disk");
const ASKED = subjectThatMayWorkAgain("what is asked of the project shop");
const COLOURED = "\u001b[31mThe forge is away.\u001b[0m";

let served: Served;
beforeEach(async () => {
  served = await serve({ startMs: 2 * MS_PER_DAY });
});
afterEach(() => served.close());

function keepOpen(subject: typeof DISK, words: string, since: number): Promise<void> {
  const wrong = [{ words, since: InstantSchema.parse(since) }];
  return served.app.store.transaction((tx) => tx.replaceOpenTroubles(subject, wrong));
}

async function readAnswer(): Promise<string> {
  const response = await served.call("ana", "GET", "/v1/service");
  expect(response.status).toBe(200);
  return response.text();
}

const troublesIn = (answer: string) => ServiceSchema.parse(JSON.parse(answer)).troubles;

describe("the troubles that are open, as the service answers them", () => {
  it("are an empty list when nothing goes wrong", async () => {
    expect(JSON.parse(await readAnswer())).toMatchObject({ troubles: [] });
  });

  it("are one or many, the oldest first, each with what it is about, its words and since when, and no more", async () => {
    const disk = { about: "the disk", words: "The disk is short.", since: 2 };
    await keepOpen(DISK, disk.words, disk.since);
    expect(JSON.parse(await readAnswer())).toMatchObject({ troubles: [disk] });

    await keepOpen(ASKED, "The forge is away.", 1);
    await keepOpen(subjectThatEnded("the effect e1"), "The notice was lost two days ago.", 0);
    const asked = { about: "what is asked of the project shop", words: "The forge is away.", since: 1 };
    const { troubles } = JSON.parse(await readAnswer());
    expect(troubles).toEqual([asked, disk]);
  });

  it("keep the words they were told in, which cannot command the terminal that the answer is printed in", async () => {
    await keepOpen(ASKED, COLOURED, 1);
    const answer = await readAnswer();
    expect(answer).toContain("\\u001b[31mThe forge is away.\\u001b[0m");
    expect(answer).not.toContain("\u001b");
    expect(troublesIn(answer)).toEqual([{ about: ASKED.about, words: COLOURED, since: 1 }]);
  });
});
