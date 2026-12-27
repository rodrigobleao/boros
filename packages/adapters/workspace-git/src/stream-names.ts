import { candidateRef } from "./candidate.ts";
import { branchRef } from "./git.ts";
import { passedFilesRef } from "./passed-files.ts";
import { keptOf } from "./replant.ts";
import { sealedRef } from "./seal.ts";
import { shelfRef } from "./shelf.ts";

export function namesKeptOfStream(branch: string): string[] {
  const namesOf = [shelfRef, candidateRef, sealedRef, keptOf, passedFilesRef, branchRef];
  return namesOf.map((nameOf) => nameOf(branch));
}
