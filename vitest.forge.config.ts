import { mergeConfig } from "vitest/config";
import { TestsPassedOnRetryReporter } from "./tools/verify/src/tests-tried-again.ts";
import config from "./vitest.config.ts";

export default mergeConfig(config, { test: { reporters: ["default", new TestsPassedOnRetryReporter()] } });
