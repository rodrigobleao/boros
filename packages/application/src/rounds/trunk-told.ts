import type { CommitId } from "@boros/kernel";

export function describeHowToReadTrunk(trunk: string, commit?: CommitId): string {
  const revision = commit ?? trunk;
  const branch = `the branch ${trunk}`;
  const named = commit === undefined ? branch : `the commit ${commit} of ${branch}`;
  return `This folder is the repository of the project, with no file checked out. Read the code as ${named} has it, through git: \`git ls-tree -r --name-only ${revision}\` lists the files, \`git show ${revision}:<path>\` prints one, and \`git grep -n <text> ${revision}\` searches them all.`;
}
