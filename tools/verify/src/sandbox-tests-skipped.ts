export type EndedTest = Readonly<{
  fullName: string;
  module: Readonly<{ relativeModuleId: string }>;
  result: () => Readonly<{ state: string }>;
}>;

export type FileOfEndedTests = Readonly<{ children: Readonly<{ allTests: () => Iterable<EndedTest> }> }>;

const PLATFORM_THAT_ALWAYS_HAS_A_SANDBOX: NodeJS.Platform = "darwin";
const SKIPPED_FOR_WANT_OF_A_SANDBOX = "A test was skipped, since no sandbox works here:";
const WHY_A_SKIPPED_TEST_IS_REFUSED =
  "pnpm check:sandbox fails on macOS when a test is skipped, since a skipped test proves nothing about the sandbox. macOS starts no sandbox inside another: run the command where no sandbox holds it.";

export function refusalOfTestsSkippedOnMacos(
  platform: NodeJS.Platform,
  tests: readonly EndedTest[],
): string | undefined {
  if (platform !== PLATFORM_THAT_ALWAYS_HAS_A_SANDBOX) return undefined;
  const skipped = tests.filter((test) => test.result().state === "skipped");
  if (skipped.length === 0) return undefined;
  const named = skipped.map(
    ({ module, fullName }) => `${SKIPPED_FOR_WANT_OF_A_SANDBOX} ${module.relativeModuleId} > ${fullName}`,
  );
  return [...named, WHY_A_SKIPPED_TEST_IS_REFUSED].join("\n");
}

export class SandboxTestsSkippedReporter {
  private readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform) {
    this.platform = platform;
  }

  onTestRunEnd(files: readonly FileOfEndedTests[]): void {
    const tests = files.flatMap((file) => [...file.children.allTests()]);
    const refusal = refusalOfTestsSkippedOnMacos(this.platform, tests);
    if (refusal === undefined) return;
    process.stdout.write(`${refusal}\n`);
    process.exitCode = 1;
  }
}
