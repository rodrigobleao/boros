import { type Fetch, type FetchAsSeen, fitFetchesToReport } from "@boros/application";
import { FIRST_ANSWERED_HTTP_STATUS, FIRST_HTTP_STATUS_PAST_ANSWERED } from "./constants.ts";
import {
  FetchCallSchema,
  FetchOutputSchema,
  SaidBlocksSchema,
  ToolResultSchema,
  ToolResultsSchema,
} from "./messages.ts";

const ONE_RESULT = 1;

function isAnsweredHttpStatus(code: number): boolean {
  return code >= FIRST_ANSWERED_HTTP_STATUS && code < FIRST_HTTP_STATUS_PAST_ANSWERED;
}

function isOutputOfAnsweredFetch(output: unknown): boolean {
  const fetch = FetchOutputSchema.safeParse(output);
  return fetch.success && isAnsweredHttpStatus(fetch.data.code);
}

export class FetchesSeen {
  private readonly fetches = new Map<string, FetchAsSeen>();

  followMessageOfSession(message: unknown): void {
    const said = SaidBlocksSchema.safeParse(message);
    if (said.success) this.noteFetchCalls(said.data.message.content);
    const results = ToolResultsSchema.safeParse(message);
    if (results.success) this.noteFetchResults(results.data.message.content, results.data.tool_use_result);
  }

  listFetchesForReport(): Fetch[] {
    return fitFetchesToReport([...this.fetches.values()]);
  }

  private noteFetchCalls(blocks: readonly unknown[]): void {
    for (const block of blocks) {
      const call = FetchCallSchema.safeParse(block);
      if (!call.success || this.fetches.has(call.data.id)) continue;
      this.fetches.set(call.data.id, { status: "unanswered", address: call.data.input.url });
    }
  }

  private noteFetchResults(blocks: readonly unknown[], output: unknown): void {
    const results = blocks.flatMap((block) => {
      const parsed = ToolResultSchema.safeParse(block);
      return parsed.success ? [parsed.data] : [];
    });
    // why: one output in a message that answers several calls is of no call that can be told; held by "reads no output that a message holds for several results"
    const outputOfTheOneResult = results.length === ONE_RESULT ? output : undefined;
    for (const result of results) {
      const call = this.fetches.get(result.tool_use_id);
      if (call === undefined) continue;
      const answered = result.is_error !== true && isOutputOfAnsweredFetch(outputOfTheOneResult);
      this.fetches.set(
        result.tool_use_id,
        answered
          ? { status: "answered", address: call.address, text: result.content }
          : { status: "unanswered", address: call.address },
      );
    }
  }
}
