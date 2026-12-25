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

const NO_RESEARCH =
  "The scripted runtime researches only with instructions written in JSON that hold, under `answer`, the answer and, under `fetched`, the pages the run fetched.";

export type ScriptedOutcome = { readonly ending: RunEnding; readonly fetched?: Fetch[] };

type ParsedInstructions =
  | { readonly kind: "script"; readonly script: z.infer<typeof ResearchScriptSchema> }
  | { readonly kind: "not-a-script" };

function parseResearchScript(instructions: string): ParsedInstructions {
  try {
    return { kind: "script", script: ResearchScriptSchema.parse(JSON.parse(instructions)) };
  } catch {
    return { kind: "not-a-script" };
  }
}

export function researchAsScripted(request: RunRequest): ScriptedOutcome {
  const parsed = parseResearchScript(request.instructions);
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
