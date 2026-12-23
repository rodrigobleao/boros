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

/**
 * What a workspace answers, by throwing it, when it holds something that boros commits for nobody
 * and that whoever worked there can take away. Its message says what that is, where, and what to
 * do about it. No candidate is taken. A round of gates that meets it ends as a refusal that says
 * the same, so the next run reads it: anything else that asked for the tree of the workspace fails.
 */
export class CandidateRefused extends Error {}
