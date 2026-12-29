import { parse } from "yaml";
import { z } from "zod";
import type { Finding } from "../finding.ts";
import type { TextOfFile } from "../shared/doc-paths.ts";

export const FOLDER_OF_THE_SKILL_TEXTS = ".claude/skills/";

const NAME_OF_A_SKILL_TEXT = "SKILL.md";
const ENDING_OF_A_REFERENCE_FILE = ".md";
const FOLDER_SEPARATOR = "/";
const DESIGN_OF_THE_KITS_PATH = "docs/design/kits.md";

// why: decision D7 and issue #2163: once #2105 lands, a brief will join a text from its first character and cut it here, so the In short section must end before the cut; held by "refuses a text whose In short section ends past the cut of a brief"
export const MAX_TEXT_THROUGH_IN_SHORT_CHARS = 1_500;

const FRONT_MATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const HEADING_OF_IN_SHORT = /^## In short[ \t]*$/m;
const START_OF_THE_NEXT_SECTION = "\n## ";
const ID_OF_A_RULE_NAMED_IN_A_TEXT = /(?<![\w@./-])boros\/[a-z0-9]+(?:-[a-z0-9]+)*/g;
const ID_OF_A_RULE_WRITTEN_IN_A_CHECK = /"(boros\/[a-z0-9]+(?:-[a-z0-9]+)*)"/g;

const FOLDER_OF_THE_CHECKS = "tools/verify/src/";
const ENDING_OF_A_CHECK = ".ts";
const ENDING_OF_A_TEST = ".test.ts";
const FOLDER_OF_TEST_HELPERS = "/testing/";

const KEYS_THAT_THE_PROJECT_FILE_HOLDS = ["applies-to", "gate"];

const FrontMatterSchema = z.strictObject({
  name: z.string(),
  description: z.string(),
  "hand-only": z.boolean().optional(),
});

const MapOfKeysSchema = z.record(z.string(), z.unknown());

type FrontMatter = z.infer<typeof FrontMatterSchema>;

type ReadingOfFrontMatter =
  | Readonly<{ kind: "read"; frontMatter: FrontMatter }>
  | Readonly<{ kind: "refused"; problem: string; fix: string }>;

export type SkillLibrary = Readonly<{
  repositoryPaths: readonly string[];
  skillTexts: readonly TextOfFile[];
  ruleIds: ReadonlySet<string>;
}>;

const FIX_OF_THE_FRONT_MATTER =
  "Start the file with a front matter between two lines of ---: name, the name of its folder; description, what the text is for and when to read it; and hand-only: true if no brief is ever given it.";

export function isSkillText(path: string): boolean {
  const insideTheFolder = path.slice(FOLDER_OF_THE_SKILL_TEXTS.length).split(FOLDER_SEPARATOR);
  return (
    path.startsWith(FOLDER_OF_THE_SKILL_TEXTS) &&
    insideTheFolder.length === 2 &&
    insideTheFolder[1] === NAME_OF_A_SKILL_TEXT
  );
}

export function isSourceOfACheck(path: string): boolean {
  return (
    path.startsWith(FOLDER_OF_THE_CHECKS) &&
    path.endsWith(ENDING_OF_A_CHECK) &&
    !path.endsWith(ENDING_OF_A_TEST) &&
    !path.includes(FOLDER_OF_TEST_HELPERS)
  );
}

export function ruleIdsReportedByChecks(sourcesOfChecks: readonly TextOfFile[]): Set<string> {
  return new Set(
    sourcesOfChecks.flatMap((source) =>
      [...source.text.matchAll(ID_OF_A_RULE_WRITTEN_IN_A_CHECK)].map(([, id = ""]) => id),
    ),
  );
}

function folderOfSkillText(path: string): string {
  const [folder = ""] = path.slice(FOLDER_OF_THE_SKILL_TEXTS.length).split(FOLDER_SEPARATOR);
  return folder;
}

function parseYamlOfFrontMatter(yaml: string): unknown {
  try {
    return parse(yaml);
  } catch (error) {
    return new Error(String(error));
  }
}

function keyOfTheProjectFileIn(parsedYaml: unknown): string | undefined {
  const keys = MapOfKeysSchema.safeParse(parsedYaml);
  if (!keys.success) return undefined;
  return KEYS_THAT_THE_PROJECT_FILE_HOLDS.find((key) => Object.hasOwn(keys.data, key));
}

function refusedFrontMatter(problem: string): ReadingOfFrontMatter {
  return { kind: "refused", problem, fix: FIX_OF_THE_FRONT_MATTER };
}

function readFrontMatter(text: string): ReadingOfFrontMatter {
  const yaml = FRONT_MATTER.exec(text)?.[1];
  if (yaml === undefined) return refusedFrontMatter("It does not start with a front matter.");
  const parsedYaml = parseYamlOfFrontMatter(yaml);
  if (parsedYaml instanceof Error) {
    const [firstLine = ""] = parsedYaml.message.split("\n");
    return refusedFrontMatter(`Its front matter is not YAML: ${firstLine}`);
  }
  const keyOfTheProjectFile = keyOfTheProjectFileIn(parsedYaml);
  if (keyOfTheProjectFile !== undefined) {
    return {
      kind: "refused",
      problem: `Its front matter says ${keyOfTheProjectFile}, and which text a run is given is said by the project file alone, as ${DESIGN_OF_THE_KITS_PATH} decides, so that the two places cannot disagree.`,
      fix: `Take ${keyOfTheProjectFile} out of the front matter, and turn the text on in the key texts of the project file.`,
    };
  }
  const reading = FrontMatterSchema.safeParse(parsedYaml);
  if (reading.success) return { kind: "read", frontMatter: reading.data };
  const issues = reading.error.issues.map(({ path: [key = ""], message }) =>
    `${String(key)} ${message}`.trim(),
  );
  return refusedFrontMatter(`Its front matter does not parse: ${issues.join("; ")}.`);
}

function headerFinding(path: string, problem: string, fix: string): Finding {
  return { rule: "boros/skill-header", where: path, problem, fix };
}

function headerFindings(skillText: TextOfFile, reading: ReadingOfFrontMatter): Finding[] {
  if (reading.kind === "refused") return [headerFinding(skillText.path, reading.problem, reading.fix)];
  const folder = folderOfSkillText(skillText.path);
  return [
    ...(reading.frontMatter.name === folder
      ? []
      : [
          headerFinding(
            skillText.path,
            `Its name is ${reading.frontMatter.name}, and its folder is ${folder}.`,
            "Write the name of the folder as the name, or rename the folder.",
          ),
        ]),
    ...(reading.frontMatter.description.trim() === ""
      ? [
          headerFinding(
            skillText.path,
            "Its description is empty.",
            "Say what the text is for and when to read it: the description is how an agent finds the text.",
          ),
        ]
      : []),
  ];
}

function endOfInShort(text: string): number | undefined {
  const heading = HEADING_OF_IN_SHORT.exec(text);
  if (heading === null) return undefined;
  const nextSection = text.indexOf(START_OF_THE_NEXT_SECTION, heading.index);
  return nextSection === -1 ? text.length : nextSection;
}

function inShortFindings(skillText: TextOfFile, reading: ReadingOfFrontMatter): Finding[] {
  const end = endOfInShort(skillText.text);
  if (end === undefined) {
    if (reading.kind !== "read" || reading.frontMatter["hand-only"] === true) return [];
    return [
      {
        rule: "boros/skill-short",
        where: skillText.path,
        problem:
          'It has no "## In short" section, and every text that a brief may be given needs one: a brief joins a text from its start.',
        fix: "Write a ## In short section right after the title, or say hand-only: true if no brief is ever given the text.",
      },
    ];
  }
  if (end <= MAX_TEXT_THROUGH_IN_SHORT_CHARS) return [];
  return [
    {
      rule: "boros/skill-short",
      where: skillText.path,
      problem: `From its first character to the end of its "## In short" section it has ${end} characters, and once #2105 lands a brief will join a text from its start and cut it at ${MAX_TEXT_THROUGH_IN_SHORT_CHARS}.`,
      fix: "Shorten the front matter, the title or the In short section, and move what does not fit to a later section.",
    },
  ];
}

function ruleIdFindings(skillText: TextOfFile, ruleIds: ReadonlySet<string>): Finding[] {
  return skillText.text.split("\n").flatMap((line, index) =>
    [...line.matchAll(ID_OF_A_RULE_NAMED_IN_A_TEXT)]
      .map((match) => match[0])
      .filter((id) => !ruleIds.has(id))
      .map((id) => ({
        rule: "boros/skill-rule-id",
        where: `${skillText.path}:${index + 1}`,
        problem: `It names ${id}, which no check of tools/verify and no lint rule reports.`,
        fix: "Write the id as the check or the lint rule reports it, or take the sentence out.",
      })),
  );
}

function isReferenceFileOfASkill(path: string, repositoryPaths: readonly string[]): boolean {
  const ownSkillText = `${FOLDER_OF_THE_SKILL_TEXTS}${folderOfSkillText(path)}${FOLDER_SEPARATOR}${NAME_OF_A_SKILL_TEXT}`;
  return path.endsWith(ENDING_OF_A_REFERENCE_FILE) && repositoryPaths.includes(ownSkillText);
}

function strayFileFindings(repositoryPaths: readonly string[]): Finding[] {
  return repositoryPaths
    .filter((path) => path.startsWith(FOLDER_OF_THE_SKILL_TEXTS))
    .filter((path) => !isSkillText(path) && !isReferenceFileOfASkill(path, repositoryPaths))
    .map((path) => ({
      rule: "boros/skill-file",
      where: path,
      problem: `It is in ${FOLDER_OF_THE_SKILL_TEXTS}, and it is neither the ${NAME_OF_A_SKILL_TEXT} of a skill nor a .md file in the folder of one.`,
      fix: `Move it out of ${FOLDER_OF_THE_SKILL_TEXTS}, or make it a reference file: a .md file in the folder of a skill that has its ${NAME_OF_A_SKILL_TEXT}.`,
    }));
}

export function skillTextFindings(library: SkillLibrary): Finding[] {
  return [
    ...library.skillTexts.flatMap((skillText) => {
      const reading = readFrontMatter(skillText.text);
      return [
        ...headerFindings(skillText, reading),
        ...inShortFindings(skillText, reading),
        ...ruleIdFindings(skillText, library.ruleIds),
      ];
    }),
    ...strayFileFindings(library.repositoryPaths),
  ];
}
