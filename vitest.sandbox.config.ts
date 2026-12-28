import { mergeConfig } from "vitest/config";
import { SandboxTestsSkippedReporter } from "./tools/verify/src/sandbox-tests-skipped.ts";
import config from "./vitest.forge.config.ts";

export default mergeConfig(config, {
  test: { reporters: [new SandboxTestsSkippedReporter(process.platform)] },
});
