import { candidateRef } from "./candidate.ts";
import { branchRef } from "./git.ts";
import { keptOf } from "./replant.ts";
import { sealedRef } from "./seal.ts";
import { shelfRef } from "./shelf.ts";

export function namesKeptOfStream(branch: string): string[] {
  return [shelfRef(branch), candidateRef(branch), sealedRef(branch), keptOf(branch), branchRef(branch)];
}
