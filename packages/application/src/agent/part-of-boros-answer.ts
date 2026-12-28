import {
  MAX_PART_OF_BOROS_NAME_CHARS,
  MAX_PART_OF_BOROS_PATH_CHARS,
  type PartOfBoros,
  PartOfBorosSchema,
} from "@boros/kernel";
import { z } from "zod";
import { oneLine } from "../shared/text.ts";
import { clipTo } from "./ask-runtime.ts";
import { FILES_OF_EACH_BRIEF } from "./files-of-briefs.ts";

const KindOfPartSchema = PartOfBorosSchema.unwrap().shape.kind;

export const PartOfBorosAnswerSchema = z
  .object({ kind: KindOfPartSchema, name: z.string() })
  .optional()
  .catch(undefined);
type PartOfBorosAnswer = z.infer<typeof PartOfBorosAnswerSchema>;

export const PART_OF_BOROS_JSON_SCHEMA = {
  type: "object",
  description:
    "Only when what is wrong is in boros itself, the program that gives this work to agents and judges it, and not in the work: the part of boros that would have to change. Fill it only when something you read or ran shows the fault, as when a review asks for what a rule refuses. Leave it out for a fault of the work, of the request or of the project's own code, and when in doubt",
  properties: {
    kind: {
      type: "string",
      enum: KindOfPartSchema.options,
      description:
        "rule for one that refuses what it should not, brief for what boros tells an agent, gate for a check that judges the work, setup for what makes the folder of a run ready",
    },
    name: {
      type: "string",
      description: `Which one. For a brief, the kind of work it is for, one of these: ${Object.keys(FILES_OF_EACH_BRIEF).join(", ")}. For a rule, a gate or a setup, the path, from the root of the repository of boros, of the file that would have to change`,
    },
  },
  required: ["kind", "name"],
  additionalProperties: false,
} as const;

export const PART_OF_BOROS_NAMED_BY_RUN_JSON_SCHEMA = {
  ...PART_OF_BOROS_JSON_SCHEMA,
  description: `${PART_OF_BOROS_JSON_SCHEMA.description}. It goes with the status blocked and also with done: a run that did what it could about a finding that a rule of the repository refuses is done, and is the only one that can say so. With any other status it is not kept`,
} as const;

const NAME_OF_PART_LEFT_UNNAMED = "not named";

function readPathInsideRepository(name: string): string | undefined {
  const folders = name.split("/").filter((folder) => folder !== "" && folder !== ".");
  const path = folders.join("/");
  if (name.startsWith("/") || folders.includes("..") || path === "") return undefined;
  return path.length > MAX_PART_OF_BOROS_PATH_CHARS ? undefined : path;
}

function findBriefByWorkOrFile(name: string, paths: readonly string[]): PartOfBoros | undefined {
  const found = Object.entries(FILES_OF_EACH_BRIEF).find(
    ([work, files]) => work === name || files.some((file) => paths.includes(file)),
  );
  return found && { kind: "brief", name: found[0], paths: [...found[1]] };
}

function buildPartOfBoros({ kind, name }: NonNullable<PartOfBorosAnswer>): PartOfBoros {
  const named = oneLine(name);
  const path = readPathInsideRepository(named);
  const paths = path === undefined ? [] : [path];
  const brief = kind === "brief" ? findBriefByWorkOrFile(named, paths) : undefined;
  const shown = named === "" ? NAME_OF_PART_LEFT_UNNAMED : clipTo(named, MAX_PART_OF_BOROS_NAME_CHARS);
  return brief ?? { kind, name: shown, paths };
}

export function reportPartOfBorosNamedIn(answer: { readonly partOfBoros?: PartOfBorosAnswer }): {
  partOfBoros?: PartOfBoros;
} {
  return answer.partOfBoros === undefined ? {} : { partOfBoros: buildPartOfBoros(answer.partOfBoros) };
}
