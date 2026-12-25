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

function parseResearchScript(instructions: string): z.infer<typeof ResearchScriptSchema> | undefined {
  try {
    return ResearchScriptSchema.safeParse(JSON.parse(instructions)).data;
  } catch {
    return undefined;
  }
}

export function researchAsScripted(request: RunRequest): ScriptedOutcome {
  const script = parseResearchScript(request.instructions);
  if (script === undefined) return { ending: { kind: "failed", why: NO_RESEARCH } };
  return { ending: { kind: "answered", answer: script.answer }, fetched: fitFetchesToReport(script.fetched) };
}
