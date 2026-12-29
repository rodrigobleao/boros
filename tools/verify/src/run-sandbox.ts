export const WHAT_TO_RUN_INSIDE_A_RUN =
  "pnpm verify and pnpm test cannot pass in the sandbox of a run: run pnpm lint, pnpm typecheck and the tests of your change one file at a time, as in pnpm exec vitest run packages/kernel/src/plan/tests/risk.test.ts; the forge runs the mutation check and the whole verification once, on the whole change, and what they find comes back to a run.";
