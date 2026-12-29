export function describeHowToReadTrunk(trunk: string): string {
  return `This folder is the repository of the project, with no file checked out. Read the code as the branch ${trunk} has it, through git: \`git ls-tree -r --name-only ${trunk}\` lists the files, \`git show ${trunk}:<path>\` prints one, and \`git grep -n <text> ${trunk}\` searches them all.`;
}
