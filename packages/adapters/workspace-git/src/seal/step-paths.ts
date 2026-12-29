import type { StreamId } from "@boros/kernel";
import { pathsChangedBetween } from "../reading/changes.ts";
import type { Bound } from "../shared/git.ts";
import { listCommitsMarkedByStream } from "./seal.ts";
import { isMarkOfAsk } from "./seal-message.ts";

export async function listPathsChangedBySeal(
  checkout: Bound,
  { repository, trunk }: { readonly repository: string; readonly trunk: string },
  stream: StreamId,
  ask: number,
): Promise<string[]> {
  const { marked } = await listCommitsMarkedByStream(checkout, trunk, stream);
  const sealed = marked.find(({ marks }) => marks.every((mark) => isMarkOfAsk(mark, ask)));
  return sealed === undefined ? [] : pathsChangedBetween(repository, `${sealed.id}^`, sealed.id);
}
