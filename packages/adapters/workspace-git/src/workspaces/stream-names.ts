import { candidateRef } from "../candidate/candidate.ts";
import { shelfRef } from "../candidate/shelf.ts";
import { passedFilesRef } from "../reading/passed-files.ts";
import { sealedRef } from "../seal/seal.ts";
import { branchRef } from "../shared/git.ts";
import { keptOf } from "../trunk/replant.ts";

export function namesKeptOfStream(branch: string): string[] {
  const namesOf = [shelfRef, candidateRef, sealedRef, keptOf, passedFilesRef, branchRef];
  return namesOf.map((nameOf) => nameOf(branch));
}
