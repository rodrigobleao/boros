import { describe, expect, it } from "vitest";
import type { FittedInterviewAnswer } from "../../requests/interview-fitting.ts";
import {
  answersOfIssues,
  interviewBriefInput,
  NOW_OF_INTERVIEW,
  openingOfInterview,
} from "../../testing/interview-briefs.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened } from "../../testing/stored.ts";
import { type InterviewBriefInput, writeInterviewBrief } from "../interview-brief.ts";

const ESC = "\u001b";
const UNSEEN = `${ESC}[31m\u0000\u0008\u009b\u200b\u202e\u2066\ufeff\u3164\ufe0f\u{e0041}${ESC}]0;owned\u0007`;
const HIDDEN = `Sell${UNSEEN} maps`;

const ANSWER_HIDDEN_IN_EVERY_FIELD: FittedInterviewAnswer = {
  asks: "project",
  understood: HIDDEN,
  said: [HIDDEN],
  behaviour: [{ id: "b1", statement: HIDDEN }],
  decided: [
    {
      id: "d1",
      point: HIDDEN,
      taken: HIDDEN,
      reason: HIDDEN,
      source: { kind: "judgment" },
      change: "cheap",
    },
  ],
  improvements: [
    {
      id: "i1",
      asked: HIDDEN,
      better: HIDDEN,
      reason: HIDDEN,
      source: { kind: "judgment" },
      cost: HIDDEN,
      replaces: [HIDDEN],
      statements: [HIDDEN],
      unit: HIDDEN,
    },
  ],
  examined: [HIDDEN],
  market: [{ id: "m1", does: HIDDEN, source: { kind: "page", address: HIDDEN, quote: HIDDEN } }],
  out: [HIDDEN],
  stages: [{ id: "s1", name: HIDDEN, ends: HIDDEN, why: HIDDEN }],
  units: [{ name: HIDDEN, why: HIDDEN, holds: [HIDDEN], after: [HIDDEN] }],
  unsettled: [{ what: HIDDEN, why: HIDDEN, taken: HIDDEN }],
  cutFields: [],
};

const commandOf = (command: string) => {
  const [, shown] = openingOfInterview({ command }).split(/(?<=`:)\n=== 1 ===\n|\n=== 1 ===\n\n/);
  return shown;
};

describe("what a person cannot see, in the brief of an interview", () => {
  it.each<{ part: string; hidden: Partial<InterviewBriefInput>; shown: string }>([
    { part: "the command", hidden: { command: HIDDEN }, shown: "=== 1 ===\nSell maps\n=== 1 ===" },
    {
      part: "the request of a stream",
      hidden: {
        histories: [historyToldBy("maps", [[NOW_OF_INTERVIEW, { ...opened, intent: HIDDEN }]])],
      },
      shown: "- maps, under way: Sell maps\n",
    },
    {
      part: "the title of an issue",
      hidden: { issuesRead: answersOfIssues({ number: 1, title: HIDDEN }) },
      shown: '- #1 "Sell maps": ',
    },
    {
      part: "what was found of an issue",
      hidden: {
        issuesRead: answersOfIssues({ number: 1, title: "Maps", answer: { kind: "not_known", why: HIDDEN } }),
      },
      shown: "found: Sell maps\n",
    },
    {
      part: "the earlier answer",
      hidden: {
        earlier: { kind: "correction", answer: ANSWER_HIDDEN_IN_EVERY_FIELD },
      },
      shown: "understood: Sell maps\nsaid:\n- Sell maps\nbehaviour:\nb1: Sell maps\n",
    },
    {
      part: "why the first answer was refused",
      hidden: { whyFirstAnswerWasRefused: HIDDEN },
      shown: "given and refused. Sell maps\n",
    },
  ])("is taken out of $part", ({ hidden, shown }) => {
    const written = writeInterviewBrief(interviewBriefInput(hidden));
    const { opening = "", followUp = "" } = written.kind === "written" ? written.brief : {};
    expect(opening).toContain(shown);
    expect(`${opening}${followUp}`.replaceAll("\n", "")).not.toMatch(
      /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]|owned/u,
    );
  });

  it("takes no word away with a title that is never ended, in any part", () => {
    const words = `Sell${ESC}]0; no maps`;
    const opening = openingOfInterview({
      command: words,
      histories: [historyToldBy("maps", [[NOW_OF_INTERVIEW, { ...opened, intent: words }]])],
      issuesRead: answersOfIssues({ number: 1, title: words }),
      earlier: { kind: "correction", answer: { ...ANSWER_HIDDEN_IN_EVERY_FIELD, understood: words } },
      whyFirstAnswerWasRefused: words,
    });
    expect(opening).toContain("=== 1 ===\nSell]0; no maps\n=== 1 ===");
    expect(opening).toContain("- maps, under way: Sell]0; no maps\n");
    expect(opening).toContain('- #1 "Sell]0; no maps": ');
    expect(opening).toContain("understood: Sell]0; no maps\n");
    expect(opening).toContain("given and refused. Sell]0; no maps\n");
  });

  it("leaves the lines of the command as they were, and those of a title and of a request joined", () => {
    expect(commandOf("Sell maps.\r\n\r\n  - old ones\n\tand new ones\n")).toBe(
      "Sell maps.\n\n  - old ones\n and new ones\n",
    );
    const opening = openingOfInterview({
      histories: [historyToldBy("maps", [[NOW_OF_INTERVIEW, { ...opened, intent: "Sell\n\nmaps" }]])],
      issuesRead: answersOfIssues({ number: 1, title: "Sell\n\nold maps" }),
    });
    expect(opening).toContain("- maps, under way: Sell maps\n");
    expect(opening).toContain('- #1 "Sell old maps": ');
  });
});
