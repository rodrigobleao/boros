import type { CommitId } from "@boros/kernel";

export type PathsChangedInBoros =
  { readonly kind: "told"; readonly paths: readonly string[] } | { readonly kind: "cannot_tell" };

export interface CodeOfBoros {
  pathsChangedInBoros(stoppedUnder: CommitId, running: CommitId): Promise<PathsChangedInBoros>;
}
