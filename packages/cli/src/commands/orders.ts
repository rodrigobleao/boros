import {
  type Application,
  type CommandResult,
  type ProjectConfig,
  type RequestResult,
  streamOf,
} from "@boros/application";
import type { StreamId } from "@boros/kernel";
import { EXIT_FAILED, EXIT_OK, SHORT_COMMIT_CHARS } from "../constants.ts";

type Say = (line: string) => void;

export function sayEachLine(say: Say, lines: readonly string[]): number {
  for (const line of lines) say(line);
  return EXIT_OK;
}

function describeResultOfRequest(result: RequestResult): string {
  switch (result.kind) {
    case "after_refused":
      return `refused: it may not come after ${result.name}, which is no other stream of this project`;
    case "replaced_not_found":
      return `refused: it may not replace ${result.name}, which is no stream of this project`;
    case "replaced_not_cancelled":
      return `refused: it may not replace ${result.name}, which was neither cancelled nor told to stop`;
    case "cycle_refused": {
      const { name, replaced } = result;
      const why = name === replaced ? "" : `, which waits on ${replaced} itself or through other streams`;
      return `refused: it may not replace ${replaced} and come after ${name}${why}`;
    }
    case "rejected":
      return `rejected: ${result.rejection.reason}, the stream is ${result.rejection.status}`;
    case "refused":
    case "accepted":
    case "duplicate":
      return result.kind;
  }
}

/** Says what came of an order to a stream, and why not when the rules of the stream refused it. */
export function sayResult(say: Say, stream: string, result: RequestResult): number {
  say(`${stream}  ${describeResultOfRequest(result)}`);
  return result.kind === "accepted" || result.kind === "duplicate" ? EXIT_OK : EXIT_FAILED;
}

/**
 * When an order named a commit that is not the one the stream keeps, says which one that is, as
 * `history` and `status` show it: whoever typed the other one finds the right one without looking.
 * A stream that no longer keeps one by the time it is read again gets nothing more said of it.
 */
export async function sayKeptCommit(
  say: Say,
  app: Pick<Application, "store" | "troubles">,
  project: ProjectConfig,
  stream: StreamId,
  result: CommandResult,
): Promise<void> {
  if (result.kind !== "rejected" || result.rejection.reason !== "another_commit") return;
  const state = (await streamOf(app, project, stream))?.state;
  // Nothing holds the stream between the refusal and this reading: the API or another command may have moved it.
  if (state?.status !== "parked" || !("head" in state.at)) return;
  say(`the stream keeps commit ${state.at.head.slice(0, SHORT_COMMIT_CHARS)}`);
}
