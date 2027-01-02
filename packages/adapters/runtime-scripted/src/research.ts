import { type Fetch, fitFetchesToReport, type RunEnding, type RunRequest } from "@boros/application";
import { z } from "zod";

const ResearchScriptSchema = z.strictObject({
  answer: z.record(z.string(), z.unknown()),
  fetched: z.array(
    z.discriminatedUnion("status", [
      z.strictObject({ status: z.literal("answered"), address: z.string(), text: z.string() }),
      z.strictObject({ status: z.literal("unanswered"), address: z.string() }),
    ]),
  ),
});

export const RESEARCH_VARIABLE = "BOROS_SCRIPTED_RESEARCH";

const NO_RESEARCH = `The scripted runtime researches only with a script written in JSON, in its instructions or in the variable ${RESEARCH_VARIABLE} of the machine, that holds, under \`answer\`, the answer and, under \`fetched\`, the pages the run fetched.`;

export type ScriptedOutcome = { readonly ending: RunEnding; readonly fetched?: Fetch[] };

type ParsedResearch =
  | { readonly kind: "script"; readonly script: z.infer<typeof ResearchScriptSchema> }
  | { readonly kind: "not-a-script" };

function parseResearchScript(written: string): ParsedResearch {
  try {
    return { kind: "script", script: ResearchScriptSchema.parse(JSON.parse(written)) };
  } catch {
    return { kind: "not-a-script" };
  }
}

export function researchAsScripted(request: RunRequest): ScriptedOutcome {
  const instructed = parseResearchScript(request.instructions);
  const parsed =
    instructed.kind === "script" ? instructed : parseResearchScript(`${process.env[RESEARCH_VARIABLE]}`);
  switch (parsed.kind) {
    case "script":
      return {
        ending: { kind: "answered", answer: parsed.script.answer },
        fetched: fitFetchesToReport(parsed.script.fetched),
      };
    case "not-a-script":
      return { ending: { kind: "failed", why: NO_RESEARCH } };
  }
}
