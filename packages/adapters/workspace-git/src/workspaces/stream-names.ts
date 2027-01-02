import { candidateRef } from "../candidate/candidate.ts";
import { sealedRef } from "../candidate/mark-of-seal.ts";
import { shelfRef } from "../candidate/shelf.ts";
import { passedFilesRef } from "../reading/passed-files.ts";
import { branchRef } from "../shared/git.ts";
import { ownWorkRef } from "../trunk/heads-of-own-work.ts";
import { joinedRef } from "../trunk/joined-clash.ts";
import { moveRef } from "../trunk/put-work-on-trunk.ts";
import { keptOf } from "../trunk/replant.ts";

export function namesKeptOfStream(branch: string): string[] {
  const namesOf = [
    moveRef,
    ownWorkRef,
    joinedRef,
    shelfRef,
    candidateRef,
    sealedRef,
    keptOf,
    passedFilesRef,
    branchRef,
  ];
  return namesOf.map((nameOf) => nameOf(branch));
}
