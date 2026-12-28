export const COMMIT_MESSAGE_WRITTEN_BY_BOROS =
  "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.";

export const DONE_BY_BOROS = [
  "boros makes the branch, commits each step and merges the work into the trunk by itself.",
  COMMIT_MESSAGE_WRITTEN_BY_BOROS,
  "Whoever carries out a step can do none of this, so plan no step whose only work is one of these things.",
].join("\n");
