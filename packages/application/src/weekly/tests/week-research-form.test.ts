import { MAX_SUMMARY_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { looksRecordedIn } from "../../testing/daily-readings.ts";
import { findingOfWeek, streamOfShape, weekToRead } from "../../testing/weekly-readings.ts";
import { RESEARCH_OF_WEEK_JSON_SCHEMA } from "../week-research.ts";
import golden from "./week-research.golden.json" with { type: "json" };

const ADDRESS = "https://example.com/queues";
const WORDS = "Batching the changes keeps the queue short.";

async function researchedWith(answer: object) {
  const asks = findingOfWeek({ question: "How do others keep a queue short?" });
  const week = await weekToRead([streamOfShape("books", { retried: true })], {
    findings: [asks],
    unexplained: [],
    trends: [],
  });
  week.app.world.onResearch = () => answer;
  week.app.world.onFetch = () => [{ status: "answered", address: ADDRESS, text: WORDS }];
  await week.read();
  return (await looksRecordedIn(week.app)).flatMap(({ research }) => research ?? []);
}

describe("the form in which the pages are told", () => {
  it("is the one in week-research.golden.json", () => {
    expect(JSON.parse(JSON.stringify(RESEARCH_OF_WEEK_JSON_SCHEMA))).toStrictEqual(golden);
  });
});

describe("the words that a research gave, as they are recorded", () => {
  it("stand on one line", async () => {
    const said = {
      question: 1,
      address: ADDRESS,
      claim: "They\n batch.",
      quote: "Batching the changes\nkeeps",
    };
    expect(await researchedWith({ findings: [said] })).toMatchObject([
      { pages: [{ claim: "They batch.", quote: "Batching the changes keeps" }] },
    ]);
  });

  it("are cut where a summary is when they say why there is no answer", async () => {
    const [longest, longer] = [MAX_SUMMARY_CHARS, MAX_SUMMARY_CHARS + 1].map((chars) => "w".repeat(chars));
    expect(await researchedWith({ kind: "failed", why: longest })).toMatchObject([{ why: longest }]);
    const [cut] = await researchedWith({ kind: "failed", why: longer });
    expect(cut?.kind === "failed" && cut.why.length).toBe(MAX_SUMMARY_CHARS);
  });
});
