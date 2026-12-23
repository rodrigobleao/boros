import type { CommitId } from "@boros/kernel";

/**
 * What one round of gates judges, taken once: the work of a stream as sealing the step would commit
 * it. The gates, the copy for a container and the checks at the remote all read this one, and
 * sealing commits it, so nothing that was written after it was taken is committed unjudged.
 */
export type Candidate = {
  /** The commit that holds it. It is part of no branch: the repository keeps it under a name of its own. */
  readonly commit: CommitId;
  /**
   * The file that holds what that commit changes compared with where the stream left the trunk. It
   * is a patch, as `git diff` prints one.
   */
  readonly patch: string;
};
