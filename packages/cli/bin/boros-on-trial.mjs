#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { serveVersionOnTrial } from "../src/commands/serve-on-trial.ts";

const [, , ...words] = process.argv;
process.exitCode = await serveVersionOnTrial(words);
