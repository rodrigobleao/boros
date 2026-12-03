#!/usr/bin/env node
// Thin launcher so `boros` works from anywhere once linked (pnpm link --global or an alias).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tsx = join(here, "../node_modules/.bin/tsx");
const r = spawnSync(tsx, [join(here, "../src/cli/index.ts"), ...process.argv.slice(2)], {
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --disable-warning=ExperimentalWarning`.trim(),
  },
});
process.exit(r.status ?? 1);
