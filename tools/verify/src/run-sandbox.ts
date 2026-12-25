export const WHAT_TO_RUN_INSIDE_A_RUN =
  "pnpm verify and pnpm test cannot pass in the sandbox of a run: run pnpm lint, pnpm typecheck and the tests of your change one file at a time, as in pnpm exec vitest run packages/kernel/src/work/risk.test.ts, and the forge runs the whole verification after you.";
