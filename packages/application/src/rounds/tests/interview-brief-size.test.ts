import { filled } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  answersOfIssues,
  COMMIT_OF_INTERVIEW,
  interviewAnswerAtEveryLimit,
  interviewBriefInput,
  NOW_OF_INTERVIEW,
  openingOfInterview,
  streamThatEntered,
} from "../../testing/interview-briefs.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened } from "../../testing/stored.ts";
import {
  type InterviewBriefInput,
  MAX_ENTERED_STREAMS_OF_INTERVIEW_CHARS,
  MAX_INTERVIEW_BRIEF_CHARS,
  MAX_INTERVIEW_COMMAND_CHARS,
  MAX_ISSUES_OF_INTERVIEW_CHARS,
  MAX_OPEN_STREAMS_OF_INTERVIEW_CHARS,
  writeInterviewBrief,
} from "../interview-brief.ts";

const LONGEST_COMMAND = "Sell maps. ".repeat(4_000).slice(0, MAX_INTERVIEW_COMMAND_CHARS);
const TEXT_OF_STEP = "Settle first what is wanted. ".repeat(100).trim();
const VERY_LONG_GUIDE = "Every rule has a check.\n".repeat(20_000);
const MANY = 200;
const TEXTS_OF_LONGEST_ANSWER = 186;
const REST_OF_GUIDE = `=== 1 ===\nThe guide goes on, and was cut here for the rest to fit. Read all of it with \`git show ${COMMIT_OF_INTERVIEW}:AGENTS.md\` before you answer.\n\n`;

const guideOf = (text: string) => new Map([["AGENTS.md", text]]);
const tellPlaces = <Told>(tell: (place: number) => Told) =>
  Array.from({ length: MANY }, (_, place) => tell(place));

const FULL_LISTS = {
  histories: [
    ...tellPlaces((place) =>
      historyToldBy(`open-${place}`, [
        [NOW_OF_INTERVIEW - place, { ...opened, intent: filled("Sell maps. ", 250) }],
      ]),
    ),
    ...tellPlaces((place) =>
      streamThatEntered(`entered-${place}`, NOW_OF_INTERVIEW - place, filled("Sell books. ", 250)),
    ),
  ],
  issuesRead: answersOfIssues(
    ...tellPlaces((place) => ({ number: place + 1, title: filled("Sell old maps. ", 150) })),
  ),
} satisfies Partial<InterviewBriefInput>;

const LISTS = [
  { start: /^- open-/, leftOut: "older stream", most: MAX_OPEN_STREAMS_OF_INTERVIEW_CHARS },
  { start: /^- entered-/, leftOut: "older stream", most: MAX_ENTERED_STREAMS_OF_INTERVIEW_CHARS },
  { start: /^- #/, leftOut: "older issue", most: MAX_ISSUES_OF_INTERVIEW_CHARS },
];

function measureListsOf(opening: string) {
  const lines = opening.split("\n");
  return LISTS.map(({ start, leftOut, most }) => {
    const told = lines.filter((line) => start.test(line));
    const after = lines[lines.findLastIndex((line) => start.test(line)) + 1];
    return { told, chars: told.join("\n").length, after, leftOut, most };
  });
}

describe("the size of the brief of an interview", () => {
  it("goes up to 100,000 characters, and a command up to 40,000", () => {
    expect([MAX_INTERVIEW_BRIEF_CHARS, MAX_INTERVIEW_COMMAND_CHARS]).toEqual([100_000, 40_000]);
    expect(openingOfInterview({ command: LONGEST_COMMAND })).toContain(`\n${LONGEST_COMMAND}\n`);
    expect(writeInterviewBrief(interviewBriefInput({ command: `${LONGEST_COMMAND}x` }))).toEqual({
      kind: "too_long",
      what: "command",
      chars: 40_001,
      mostChars: 40_000,
    });
  });

  it.each([
    { of: "quotation marks", mark: '"' },
    { of: "line ends", mark: "\n" },
    { of: "backslashes", mark: "\\" },
    { of: "marks of an end", mark: "=== 1 ===\n" },
  ])("holds a command of nothing but $of, as long as it may be", ({ mark }) => {
    const command = mark.repeat(MAX_INTERVIEW_COMMAND_CHARS / mark.length);
    const inWords = "x".repeat(command.length);
    expect(openingOfInterview({ command })).toContain(`\n${command}\n`);
    expect(openingOfInterview({ command })).toHaveLength(openingOfInterview({ command: inWords }).length);
  });

  it.each(["correction", "next_stage"] as const)(
    "goes whole, with the longest command, at every limit it has",
    (kind) => {
      const answer = interviewAnswerAtEveryLimit();
      const opening = openingOfInterview({
        ...FULL_LISTS,
        textsOfGuideFiles: guideOf(VERY_LONG_GUIDE),
        command: LONGEST_COMMAND,
        earlier: { kind, answer },
        guidance: TEXT_OF_STEP,
        whyFirstAnswerWasRefused: "x".repeat(500),
      });
      expect(opening).toHaveLength(MAX_INTERVIEW_BRIEF_CHARS);
      expect(opening).toContain(`\n${LONGEST_COMMAND}\n`);
      expect(opening).toContain(`\n\n${TEXT_OF_STEP}\n\n`);
      expect(opening.split(answer.understood.slice(0, 100)).length - 1).toBe(TEXTS_OF_LONGEST_ANSWER);
      expect(opening).not.toMatch(/left[- ]out(?:\.ts| of the brief|x)/);
      expect(opening).toContain(REST_OF_GUIDE);
      for (const { told, leftOut } of measureListsOf(opening)) {
        expect(opening).toContain(`\n${MANY - told.length} ${leftOut}s left out, for these to fit.\n`);
      }
    },
  );

  it("says so as a value when what goes whole cannot fit, and is written when it fits to the last character", () => {
    const around = openingOfInterview({ guidance: "" }).length;
    const guidance = "x".repeat(MAX_INTERVIEW_BRIEF_CHARS - around);
    expect(openingOfInterview({ guidance })).toHaveLength(MAX_INTERVIEW_BRIEF_CHARS);
    expect(writeInterviewBrief(interviewBriefInput({ guidance: `${guidance}x` }))).toEqual({
      kind: "too_long",
      what: "parts_that_go_whole",
      chars: 100_001,
      mostChars: 100_000,
    });
  });

  it("holds the opening of a second run to the same, with why the first answer was refused", () => {
    const whyFirstAnswerWasRefused = "It has no unit.";
    const around = openingOfInterview({ guidance: "", whyFirstAnswerWasRefused }).length;
    const guidance = "x".repeat(MAX_INTERVIEW_BRIEF_CHARS - around);
    expect(openingOfInterview({ guidance, whyFirstAnswerWasRefused })).toHaveLength(
      MAX_INTERVIEW_BRIEF_CHARS,
    );
    expect(
      writeInterviewBrief(interviewBriefInput({ guidance: `${guidance}x`, whyFirstAnswerWasRefused })),
    ).toMatchObject({ kind: "too_long", what: "parts_that_go_whole", chars: 100_001 });
  });

  it("is never past its limit, and never without its command, whatever each part holds", async () => {
    const chars = (most: number) => fc.integer({ min: 0, max: most });
    await fc.assert(
      fc.property(
        fc.record({
          command: chars(40_000),
          guide: chars(120_000),
          guidance: chars(110_000),
          lists: fc.boolean(),
        }),
        (sizes) => {
          const command = "c".repeat(sizes.command);
          const guidance = "s".repeat(sizes.guidance);
          const written = writeInterviewBrief(
            interviewBriefInput({
              ...(sizes.lists ? FULL_LISTS : {}),
              textsOfGuideFiles: guideOf("g".repeat(sizes.guide)),
              command,
              guidance,
            }),
          );
          if (written.kind === "too_long") {
            expect(sizes.command + sizes.guidance).toBeGreaterThan(95_000);
            return;
          }
          expect(written.brief.opening.length).toBeLessThanOrEqual(MAX_INTERVIEW_BRIEF_CHARS);
          expect(written.brief.opening).toContain(`\n${command}\n=== 1 ===\n\n${guidance}\n\n`);
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe("the guide in the brief of an interview", () => {
  const around = openingOfInterview({ ...FULL_LISTS, textsOfGuideFiles: guideOf("g") }).length - 1;
  const roomOfGuide = MAX_INTERVIEW_BRIEF_CHARS - around;

  it("is whole when it fits to the last character, and cut with how to read the rest when it is one longer", () => {
    const guide = "g".repeat(roomOfGuide);
    const shownOfCut = roomOfGuide - `${REST_OF_GUIDE}`.length + "=== 1 ===\n\n".length;
    const whole = openingOfInterview({ ...FULL_LISTS, textsOfGuideFiles: guideOf(guide) });
    expect(whole).toHaveLength(MAX_INTERVIEW_BRIEF_CHARS);
    expect(whole).toContain(`\n${guide}\n=== 1 ===\n\n`);
    expect(whole).not.toContain("The guide goes on");

    const cut = openingOfInterview({ ...FULL_LISTS, textsOfGuideFiles: guideOf(`${guide}h`) });
    expect(cut).toHaveLength(MAX_INTERVIEW_BRIEF_CHARS);
    expect(cut).toContain(`=== 1 ===\n${guide.slice(0, shownOfCut)}\n${REST_OF_GUIDE}`);
  });

  it("goes between the same marks when it is cut, though what is shown of it holds none of them", () => {
    const textsOfGuideFiles = guideOf(`${VERY_LONG_GUIDE}=== 1 ===`);
    const opening = openingOfInterview({ textsOfGuideFiles });
    expect(opening).toHaveLength(MAX_INTERVIEW_BRIEF_CHARS);
    expect(opening).toContain("between the two lines `=== 2 ===`:\n=== 2 ===\nEvery rule has a check.\n");
    expect(opening).toContain("\n=== 2 ===\nThe guide goes on, and was cut here for the rest to fit.");
  });

  it("is whole when it is shorter than the words that would stand for it, where only it still fits", () => {
    const textsOfGuideFiles = guideOf("Be brief.");
    const command = "Sell maps.";
    const besideText = openingOfInterview({ textsOfGuideFiles, command, guidance: "" }).length;
    const guidance = "x".repeat(MAX_INTERVIEW_BRIEF_CHARS - besideText);
    const opening = openingOfInterview({ textsOfGuideFiles, command, guidance });
    expect(opening).toHaveLength(MAX_INTERVIEW_BRIEF_CHARS);
    expect(opening).toContain("=== 1 ===\nBe brief.\n=== 1 ===\n\n");
  });
});

describe("the lists in the brief of an interview", () => {
  it("each hold up to a limit of their own, and say how many entries they left out", () => {
    const lists = measureListsOf(openingOfInterview(FULL_LISTS));
    expect(lists.map(({ most }) => most)).toEqual([12_000, 6_000, 12_000]);
    for (const { told, chars, after, leftOut, most } of lists) {
      expect(chars).toBeLessThanOrEqual(most);
      expect(chars + (told.at(-1)?.length ?? 0) + 2).toBeGreaterThan(most);
      expect(after).toBe(`${MANY - told.length} ${leftOut}s left out, for these to fit.`);
    }
  });

  it("say of one entry that it was left out, and nothing when they hold every one", () => {
    const issue = { title: "Sell maps", answer: { kind: "same_as", issue: 1 } } as const;
    const issues = tellPlaces((place) => ({ ...issue, number: place + 100 }));
    const line = '- #100 "Sell maps": asks for the same as #1\n';
    const fitting = Math.floor((MAX_ISSUES_OF_INTERVIEW_CHARS + 1) / line.length);
    const more = [...issues, ...issues.map((each) => ({ ...each, number: each.number + MANY }))];
    const tellFirst = (count: number) =>
      openingOfInterview({ issuesRead: answersOfIssues(...more.slice(0, count)) });
    expect(tellFirst(fitting)).not.toContain("left out, for these to fit");
    expect(tellFirst(fitting + 1)).toContain("\n1 older issue left out, for these to fit.\n\n");
  });

  it("leaves half of a short room to the guide, whatever the lists hold", () => {
    const guide = { textsOfGuideFiles: guideOf(VERY_LONG_GUIDE) };
    const around = openingOfInterview({ guidance: "", textsOfGuideFiles: guideOf("g") }).length;
    const roomChars = 6_000;
    const guidance = "x".repeat(MAX_INTERVIEW_BRIEF_CHARS - around - roomChars);
    const opening = openingOfInterview({ ...FULL_LISTS, ...guide, guidance });
    expect(opening).toHaveLength(MAX_INTERVIEW_BRIEF_CHARS);
    const linesOfGuide = opening.split("\n").filter((line) => line === "Every rule has a check.");
    const lists = measureListsOf(opening);
    expect(linesOfGuide.join("\n").length).toBeGreaterThan(
      lists.reduce((total, { chars }) => total + chars, 0),
    );
    for (const { told, chars } of lists) {
      expect(told.length).toBeGreaterThan(0);
      expect(chars).toBeLessThan(roomChars / 6);
    }
  });
});
