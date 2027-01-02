import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FILES_OF_EACH_BRIEF, RunRequestSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { listAsksOfAgents } from "../testing/asks-of-agents.ts";
import { type DeclarationWithWords, findWordsBehind } from "../testing/words-of-briefs.ts";

const REPOSITORY = join(import.meta.dirname, "..", "..", "..", "..");
const FOLDER_OF_STEP_TEXTS = "packages/cli/skills";
const TEXT_THAT_NO_BRIEF_JOINS_YET = "interview.md";
const inApplication = (name: string) => `packages/application/src/${name}.ts`;
const nameWords = (name: string, path: string) => `${name} of ${path}`;

const TROUBLE_OF_A_LOG_THAT_CANNOT_BE_READ = [
  nameWords("UnreadableLog", inApplication("log/log")),
  nameWords("subjectOfLogOfStream", inApplication("log/log")),
];
const REFUSAL_TO_START_A_RUN_TOLD_TO_END = [
  nameWords("throwIfRunToldToEnd", inApplication("agent/start-of-agent")),
  ...TROUBLE_OF_A_LOG_THAT_CANNOT_BE_READ,
];
const TROUBLE_OF_A_MISSING_MODEL_TOLD_AFTER_EVERY_RUN = [
  nameWords("TROUBLE_SUBJECT_OF_A_MODEL", inApplication("agent/missing-model")),
  nameWords("describeMissingModel", inApplication("agent/missing-model")),
  nameWords("nameEntryOfPolicyFile", inApplication("agent/missing-model")),
  nameWords("nameModelOfRoute", inApplication("agent/missing-model")),
  nameWords("EffectTriesSchema", "packages/kernel/src/policy/policy.ts"),
  nameWords("pathPatternSchemaOf", "packages/kernel/src/plan/path-pattern.ts"),
  nameWords("OutsideTriesSchema", "packages/kernel/src/policy/outside-tries.ts"),
];
const REFUSAL_OF_THE_PLAN_THAT_CAME_BACK = [
  nameWords("NO_PLAN", inApplication("planning/carry-out-planning")),
  nameWords("planOf", inApplication("planning/carry-out-planning")),
];
const MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG = [
  nameWords("START_OF_KEY_MARK", inApplication("shared/lines-that-hold-keys")),
  nameWords("KEY_KINDS", "packages/kernel/src/keys/formats.ts"),
  nameWords("PATTERN_OF_KEY_KIND", "packages/kernel/src/keys/formats.ts"),
];
const WORDS_LOOKED_FOR_IN_WHAT_THE_MUTATION_GATE_PRINTED = [
  "HEADINGS_ABOVE_NAMES",
  "START_OF_CLOSING_SENTENCE",
  "WORDS_BETWEEN_COUNT_AND_NAMES",
  "findPlaceOfLeftOutNames",
].map((name) => nameWords(name, inApplication("reports/tests-left-out-by-mutation")));
const JUDGING_OF_THE_ANSWERS_OF_ISSUES = {
  path: inApplication("issues/issues-judgement"),
  name: "judgeAnswersOfIssues",
};
const JUDGING_OF_THE_LENGTH_OF_A_REQUEST = {
  path: inApplication("issues/issues-judgement"),
  name: "judgeLengthOfRequest",
};
const REASONS_LOOKED_FOR_IN_OLD_ANSWERS_OF_ISSUES = nameWords(
  "REASONS_OF_ANSWERS_DROPPED_FOR_LENGTH",
  inApplication("issues/issues-due"),
);
const JUDGING_OF_THE_ANSWER_OF_THE_READER = {
  path: inApplication("improve/reading-findings"),
  name: "judgeReadingAnswer",
};
const JUDGING_OF_THE_ANSWER_OF_THE_WEEK = {
  path: inApplication("weekly/week-judgement"),
  name: "judgeWeekAnswer",
};
const JUDGING_OF_THE_QUESTIONS_OF_THE_WEEK = {
  path: inApplication("weekly/week-questions"),
  name: "judgeQuestionsOfWeek",
};
const RESEARCH_ONCE_THE_WEEK_IS_READ = {
  path: inApplication("weekly/week-research"),
  name: "researchQuestionsOfWeeks",
};

type OtherQuestion = {
  readonly writtenBy: string;
  readonly toldToNoAgentWithAllBehind?: readonly DeclarationWithWords[];
};

type FollowedWork = {
  readonly askedBy: string;
  readonly otherQuestions?: readonly OtherQuestion[];
  readonly reachedAndToldToNoAgent: readonly string[];
};

const FOLLOWED: Readonly<Record<keyof typeof FILES_OF_EACH_BRIEF, FollowedWork>> = {
  review: {
    askedBy: inApplication("review/carry-out-review"),
    reachedAndToldToNoAgent: [
      ...REFUSAL_TO_START_A_RUN_TOLD_TO_END,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
    ],
  },
  implement: {
    askedBy: inApplication("runs/carry-out-run"),
    reachedAndToldToNoAgent: [
      ...REFUSAL_TO_START_A_RUN_TOLD_TO_END,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
    ],
  },
  plan: {
    askedBy: inApplication("planning/carry-out-planning"),
    reachedAndToldToNoAgent: [
      ...REFUSAL_TO_START_A_RUN_TOLD_TO_END,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
    ],
  },
  replan: {
    askedBy: inApplication("recovery/carry-out-replanning"),
    reachedAndToldToNoAgent: [
      ...REFUSAL_OF_THE_PLAN_THAT_CAME_BACK,
      ...REFUSAL_TO_START_A_RUN_TOLD_TO_END,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
    ],
  },
  diagnose: {
    askedBy: inApplication("recovery/carry-out-diagnosis"),
    reachedAndToldToNoAgent: [
      ...REFUSAL_TO_START_A_RUN_TOLD_TO_END,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
    ],
  },
  analyze: {
    askedBy: inApplication("recovery/carry-out-analysis"),
    otherQuestions: [{ writtenBy: inApplication("recovery/carry-out-ladder-end-analysis") }],
    reachedAndToldToNoAgent: [
      ...REFUSAL_TO_START_A_RUN_TOLD_TO_END,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
    ],
  },
  propose: {
    askedBy: inApplication("rounds/rounds-of-asking"),
    otherQuestions: [
      {
        writtenBy: inApplication("improve/daily-reading"),
        toldToNoAgentWithAllBehind: [JUDGING_OF_THE_ANSWER_OF_THE_READER],
      },
    ],
    reachedAndToldToNoAgent: [
      ...TROUBLE_OF_A_LOG_THAT_CANNOT_BE_READ,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
      ...WORDS_LOOKED_FOR_IN_WHAT_THE_MUTATION_GATE_PRINTED,
    ],
  },
  read_week: {
    askedBy: inApplication("rounds/rounds-of-asking"),
    otherQuestions: [
      {
        writtenBy: inApplication("weekly/weekly-reading"),
        toldToNoAgentWithAllBehind: [
          JUDGING_OF_THE_ANSWER_OF_THE_WEEK,
          JUDGING_OF_THE_QUESTIONS_OF_THE_WEEK,
          RESEARCH_ONCE_THE_WEEK_IS_READ,
        ],
      },
    ],
    reachedAndToldToNoAgent: [
      ...TROUBLE_OF_A_LOG_THAT_CANNOT_BE_READ,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
    ],
  },
  research: {
    askedBy: inApplication("weekly/week-research"),
    reachedAndToldToNoAgent: MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
  },
  read_issues: {
    askedBy: inApplication("rounds/rounds-of-asking"),
    otherQuestions: [
      {
        writtenBy: inApplication("issues/issues-reading"),
        toldToNoAgentWithAllBehind: [JUDGING_OF_THE_ANSWERS_OF_ISSUES, JUDGING_OF_THE_LENGTH_OF_A_REQUEST],
      },
    ],
    reachedAndToldToNoAgent: [
      ...TROUBLE_OF_A_LOG_THAT_CANNOT_BE_READ,
      ...MARK_OF_A_KEY_TOLD_ONLY_THROUGH_THE_LOG,
      REASONS_LOOKED_FOR_IN_OLD_ANSWERS_OF_ISSUES,
    ],
  },
};

const FILES_BY_WORK: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(FILES_OF_EACH_BRIEF));
const listFilesOf = (work: string) => FILES_BY_WORK.get(work) ?? [];
const isWorkOfAgent = (work: string) => RunRequestSchema.unwrap().shape.purpose.safeParse(work).success;

describe("the files that write each brief", () => {
  it.each(Object.keys(FILES_OF_EACH_BRIEF))("are all in the repository: %s", (work) => {
    expect(listFilesOf(work).filter((path) => !existsSync(join(REPOSITORY, path)))).toEqual([]);
  });

  it("have every step text among them, but for the one of an interview, which no use case asks for yet", () => {
    const stepTexts = readdirSync(join(REPOSITORY, FOLDER_OF_STEP_TEXTS));
    const named = [...FILES_BY_WORK.values()].flat();
    expect(stepTexts).toContain("review.md");
    expect(stepTexts.filter((name) => !named.includes(`${FOLDER_OF_STEP_TEXTS}/${name}`))).toEqual([
      TEXT_THAT_NO_BRIEF_JOINS_YET,
    ]);
  });

  it.each(Object.entries(FOLLOWED))(
    "have among them the file that asks for it and every file whose words it may say: %s",
    (work, { askedBy, otherQuestions = [], reachedAndToldToNoAgent }) => {
      const files = listFilesOf(work);
      const words = [
        ...findWordsBehind(REPOSITORY, askedBy),
        ...otherQuestions.flatMap(({ writtenBy, toldToNoAgentWithAllBehind }) =>
          findWordsBehind(REPOSITORY, writtenBy, toldToNoAgentWithAllBehind),
        ),
      ];
      const leftOut = words.filter(({ path }) => !files.includes(path));
      expect(files).toContain(askedBy);
      expect([...new Set(leftOut.map(({ name, path }) => nameWords(name, path)))].sort()).toEqual(
        [...TROUBLE_OF_A_MISSING_MODEL_TOLD_AFTER_EVERY_RUN, ...reachedAndToldToNoAgent].sort(),
      );
    },
  );

  it("are followed from every file of the application that asks an agent for work", () => {
    const followed = Object.entries(FOLLOWED)
      .filter(([work]) => isWorkOfAgent(work))
      .map(([work, { askedBy }]) => [work, askedBy]);
    expect(listAsksOfAgents(REPOSITORY, isWorkOfAgent).sort()).toEqual(followed.sort());
  });
});
