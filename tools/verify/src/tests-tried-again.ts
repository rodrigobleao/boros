export const PASSED_WHEN_TRIED_AGAIN = "A test passed only when it was tried again:";

export type FinishedTest = Readonly<{
  fullName: string;
  module: Readonly<{ relativeModuleId: string }>;
  diagnostic: () => Readonly<{ flaky: boolean }> | undefined;
}>;

export function lineOfTestPassedOnRetry(test: FinishedTest): string | undefined {
  if (test.diagnostic()?.flaky !== true) return undefined;
  return `${PASSED_WHEN_TRIED_AGAIN} ${test.module.relativeModuleId} > ${test.fullName}`;
}

function printLineToStandardOutput(line: string): void {
  process.stdout.write(`${line}\n`);
}

export class TestsPassedOnRetryReporter {
  private readonly print: (line: string) => void;

  constructor(print: (line: string) => void = printLineToStandardOutput) {
    this.print = print;
  }

  onTestCaseResult(test: FinishedTest): void {
    const line = lineOfTestPassedOnRetry(test);
    if (line !== undefined) this.print(line);
  }
}
