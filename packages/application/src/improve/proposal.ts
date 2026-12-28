import { z } from "zod";

/**
 * What a proposer answers: requests for work, or none. It is read leniently and fitted afterwards:
 * the name becomes the name of a stream, the intent is cut where an intent ends, and of the
 * evidence only the facts that were really given are kept.
 */
export const ProposalsAnswerSchema = z.object({
  proposals: z.array(
    z.object({
      name: z.string().min(1),
      intent: z.string().trim().min(1),
      evidence: z.array(z.string()).default([]),
    }),
  ),
});
export type ProposalsAnswer = z.infer<typeof ProposalsAnswerSchema>;

export const PROPOSALS_JSON_SCHEMA = {
  type: "object",
  properties: {
    proposals: {
      type: "array",
      description: "One entry for each request. Empty when nothing is worth asking for now.",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Two to four words that name the change, in lower case, joined by dashes",
          },
          intent: {
            type: "string",
            description:
              "The request, as its owner would write it: what is wrong, where the facts show it, what must be true afterwards, and how tests hold that",
          },
          evidence: {
            type: "array",
            description: "The facts that the request rests on, each copied whole and word for word",
            items: { type: "string" },
          },
        },
        required: ["name", "intent", "evidence"],
        additionalProperties: false,
      },
    },
  },
  required: ["proposals"],
  additionalProperties: false,
} as const;

export type ProposeBriefInput = {
  /** What boros measured in the work of the project, as a program read it from the log. */
  readonly evidence: string;
  /** The branch that holds the code as it is now. */
  readonly trunk: string;
  /** The most requests that may be made now. */
  readonly most: number;
  /** How to propose: the text of the `propose` skill. */
  readonly guidance: string;
};

const FRAME =
  "You are looking at how the work on this project went, to say what should be improved in the project next. You may read and run anything here, and change nothing.";

/**
 * What a proposer is told. It reads the repository itself, where no file is checked out, so it is
 * told how to read the code of the trunk. The facts come before how to propose, so that the last
 * thing read is what to do with them.
 */
export function proposeBriefOf(input: ProposeBriefInput): string {
  const { evidence, trunk, most, guidance } = input;
  const code = `This folder is the repository of the project, with no file checked out. Read the code as the branch ${trunk} has it, through git: \`git ls-tree -r --name-only ${trunk}\` lists the files, \`git show ${trunk}:<path>\` prints one, and \`git grep -n <text> ${trunk}\` searches them all.`;
  const answer = `Answer with the requests that are worth making now, ${most} at most. None is a good answer.`;
  return [FRAME, code, evidence, guidance.trim(), answer].join("\n\n");
}
