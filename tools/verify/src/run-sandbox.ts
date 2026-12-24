/**
 * Claude Code marks the shell of its agent with the first, and its sandbox marks every command it
 * holds with the second. A run of boros is always sandboxed, so it has both. A gate that boros holds
 * in the same sandbox has only the second, and a session of a person outside it only the first: the
 * whole verification may pass in either.
 */
const MARK_OF_AN_AGENT_SHELL = "CLAUDECODE";
const MARK_OF_A_SANDBOXED_COMMAND = "SANDBOX_RUNTIME";

export const WHAT_TO_RUN_INSIDE_A_RUN =
  "pnpm verify and pnpm test cannot pass in the sandbox of a run: run pnpm lint, pnpm typecheck and the tests of your change one file at a time, as in pnpm exec vitest run packages/kernel/src/work/risk.test.ts, and the forge runs the whole verification after you.";

export function isInsideARun(environment: Readonly<Record<string, string | undefined>>): boolean {
  return (
    environment[MARK_OF_AN_AGENT_SHELL] !== undefined &&
    environment[MARK_OF_A_SANDBOXED_COMMAND] !== undefined
  );
}
