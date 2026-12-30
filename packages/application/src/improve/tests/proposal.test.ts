import { describe, expect, it } from "vitest";
import { PROPOSALS_JSON_SCHEMA, ProposalsAnswerSchema, proposeBriefOf } from "../proposal.ts";

/** The answer of a proposer as the runtime is told to hold it, written again here so that no word of it changes unseen. */
const EXPECTED_ANSWER = {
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
              "The request, as its owner would write it: what is wrong, where the facts show it, what must be true afterwards, and how tests hold that. Aim at 2000 characters: passing that refuses nothing, and 8000 is the most: a longer one is dropped",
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
};

describe("what a proposer is told", () => {
  it("is how to read the code of the trunk, the facts, how to propose, and how many requests it may make", () => {
    const brief = proposeBriefOf({
      evidence: "What boros measured:\n- gate: tests refused work 2 times, in broken",
      trunk: "develop",
      most: 3,
      guidance: "\nPropose the smallest change.\n",
    });
    expect(brief).toBe(
      [
        "You are looking at how the work on this project went, to say what should be improved in the project next. You may read and run anything here, and change nothing.",
        "This folder is the repository of the project, with no file checked out. Read the code as the branch develop has it, through git: `git ls-tree -r --name-only develop` lists the files, `git show develop:<path>` prints one, and `git grep -n <text> develop` searches them all.",
        "What boros measured:\n- gate: tests refused work 2 times, in broken",
        "Propose the smallest change.",
        "Answer with the requests that are worth making now, 3 at most. None is a good answer.",
      ].join("\n\n"),
    );
  });
});

describe("what a proposer answers", () => {
  it("is held by its runtime to requests that each have a name, an intent and the facts they rest on", () => {
    expect(PROPOSALS_JSON_SCHEMA).toEqual(EXPECTED_ANSWER);
  });

  it("is read with no request, and with requests that name no fact", () => {
    expect(ProposalsAnswerSchema.parse({ proposals: [] })).toEqual({ proposals: [] });
    expect(ProposalsAnswerSchema.parse({ proposals: [{ name: "a", intent: " Fix it. " }] })).toEqual({
      proposals: [{ name: "a", intent: "Fix it.", evidence: [] }],
    });
  });

  it.each([
    ["is no list of requests", {}],
    ["has a request with no name", { proposals: [{ name: "", intent: "Fix it.", evidence: [] }] }],
    ["has a request that asks nothing", { proposals: [{ name: "a", intent: " \n ", evidence: [] }] }],
    ["has a request with no intent", { proposals: [{ name: "a", evidence: ["a fact"] }] }],
  ])("is not read when it %s", (_why, answer) => {
    expect(ProposalsAnswerSchema.safeParse(answer).success).toBe(false);
  });
});
