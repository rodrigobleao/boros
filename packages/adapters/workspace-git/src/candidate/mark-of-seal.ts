import { gitOutput } from "../shared/git.ts";

const MARK_PREFIX = "refs/boros/sealed/";

export type MarkOfSeal = { readonly on: string | undefined; readonly message: readonly string[] };

export function sealedRef(branch: string): string {
  return `${MARK_PREFIX}${branch}`;
}

export async function readMarkOfSeal(repository: string, branch: string): Promise<MarkOfSeal> {
  const asked = ["for-each-ref", "--format=%(parent)%0a%(contents)", sealedRef(branch)];
  const [on, ...message] = (await gitOutput(repository, asked)).split("\n");
  return { on, message };
}

export async function moveMarkOfEmptySeal(
  repository: string,
  branch: string,
  { from, to }: { readonly from: string; readonly to: string },
): Promise<void> {
  const { on, message } = await readMarkOfSeal(repository, branch);
  if (on !== from) return;
  const made = ["commit-tree", `${to}^{tree}`, "-p", to, "-m", message.join("\n")];
  await gitOutput(repository, ["update-ref", sealedRef(branch), await gitOutput(repository, made)]);
}
