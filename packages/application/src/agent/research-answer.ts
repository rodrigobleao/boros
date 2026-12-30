import { z } from "zod";
import { oneLine } from "../shared/text.ts";
import { clipTo, refusalOf } from "./ask-runtime.ts";
import { MAX_FETCHES, WebAddressSchema } from "./run-fetches.ts";

// why: a claim is handed on to the run that reads the code, so it is a sentence or two and never a page; held by "cuts a claim one character over its limit with a mark, and a quote to its first characters with none"
export const MAX_RESEARCH_CLAIM_CHARS = 300;

// why: a quote only has to be found in the text of its page, which its first words are as well as all of them; held by "cuts a claim one character over its limit with a mark, and a quote to its first characters with none"
export const MAX_RESEARCH_QUOTE_CHARS = 300;

// why: a finding rests on a fetch, and a report holds no more fetches than that; held by "keeps as many findings as a report holds fetches, and the first ones of a longer list"
export const MAX_RESEARCH_FINDINGS = MAX_FETCHES;

const MAX_RESEARCH_ADDRESS_CHARS = WebAddressSchema.maxLength;

const NO_RESEARCH_ANSWER = "The research ended without the answer that was asked.";

const TextOnOneLineOrBlankSchema = z.string().overwrite(oneLine);

export const ResearchAnswerSchema = z.object({
  findings: z.array(
    z.object({
      claim: TextOnOneLineOrBlankSchema,
      address: TextOnOneLineOrBlankSchema,
      quote: TextOnOneLineOrBlankSchema,
      question: z.number().optional(),
    }),
  ),
});
export type ResearchAnswer = z.infer<typeof ResearchAnswerSchema>;

export type ResearchFinding = Readonly<ResearchAnswer["findings"][number]>;

export type ResearchReading =
  | { readonly kind: "fitted"; readonly findings: readonly ResearchFinding[] }
  | { readonly kind: "refused"; readonly why: string };

const FINDING_JSON_SCHEMA = {
  type: "object",
  properties: {
    claim: {
      type: "string",
      description: `What the page says that answers a question, in your own words. At most ${MAX_RESEARCH_CLAIM_CHARS} characters`,
    },
    address: {
      type: "string",
      description: `The address of the page that says it: a page that you fetched in this run, http or https. At most ${MAX_RESEARCH_ADDRESS_CHARS} characters: a finding with any other address is left out`,
    },
    quote: {
      type: "string",
      description: `The words of the page that show it, copied word for word from the text that the fetch gave you. At most ${MAX_RESEARCH_QUOTE_CHARS} characters: of a longer quote, the first are kept`,
    },
  },
  required: ["claim", "address", "quote"],
  additionalProperties: false,
} as const;

export const RESEARCH_JSON_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      description: `What the pages that you fetched say of the questions, one finding for each claim. Empty when no page answers. At most ${MAX_RESEARCH_FINDINGS} findings: of more, the first are kept`,
      items: FINDING_JSON_SCHEMA,
    },
  },
  required: ["findings"],
  additionalProperties: false,
} as const;

function hasClaimQuoteAndWebAddress(finding: ResearchFinding): boolean {
  return finding.claim !== "" && finding.quote !== "" && WebAddressSchema.safeParse(finding.address).success;
}

function cutFindingToLimits(finding: ResearchFinding): ResearchFinding {
  return {
    ...finding,
    claim: clipTo(finding.claim, MAX_RESEARCH_CLAIM_CHARS),
    quote: finding.quote.slice(0, MAX_RESEARCH_QUOTE_CHARS),
  };
}

export function fitResearchAnswer(given: unknown): ResearchReading {
  const read = ResearchAnswerSchema.safeParse(given);
  if (!read.success) return { kind: "refused", why: refusalOf(NO_RESEARCH_ANSWER, read.error) };
  const findings = read.data.findings
    .filter(hasClaimQuoteAndWebAddress)
    .slice(0, MAX_RESEARCH_FINDINGS)
    .map(cutFindingToLimits);
  return { kind: "fitted", findings };
}
