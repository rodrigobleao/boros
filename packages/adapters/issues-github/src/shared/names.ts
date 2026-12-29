import { createHash } from "node:crypto";
import { type CommandId, CommandIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";

/** What the stream of an issue is called, before the number of the issue. */
const PREFIX = "issue-";

/** The name of a stream that an issue may have opened, and of nothing that only looks like one. */
const STREAM_OF_ISSUE = /^issue-([1-9][0-9]*)$/;

/** How much of the digest of a repository goes into the id of a command: enough that two never meet. */
const DIGEST_CHARS = 16;

/** The stream of an issue is named after its number, so that whoever reads one finds the other. */
export function streamOf(issue: number): StreamId {
  return StreamIdSchema.parse(`${PREFIX}${issue}`);
}

/** The issue that a stream is named after, when it has such a name. */
export function issueOf(stream: StreamId): number | undefined {
  const named = stream.match(STREAM_OF_ISSUE);
  return named ? Number(named[1]) : undefined;
}

/**
 * The command that opens the stream of an issue. It is made from the repository and the number, so
 * it is the same whenever the issue is read, and the issue of another repository that has the same
 * number gets another. GitHub takes the name of a repository in any case, and so does this.
 */
export function commandOf(repository: string, issue: number): CommandId {
  const digest = createHash("sha256").update(repository.toLowerCase()).digest("hex");
  return CommandIdSchema.parse(`${PREFIX}${issue}-${digest.slice(0, DIGEST_CHARS)}`);
}
