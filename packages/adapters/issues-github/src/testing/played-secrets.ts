import { vi } from "vitest";

export const execFile = vi.fn();

type Answer = (failure: Error | null, printed: string) => void;

const PLAYED = {
  comes: { printed: "password=a-secret-of-the-test\n", failure: null, killed: false, isOutputWhole: true },
  cut: { printed: "", failure: null, killed: true, isOutputWhole: false },
  cutAfterItsOutput: {
    printed: "password=a-secret-of-the-test\n",
    failure: Object.assign(new Error("Command failed"), { code: null, signal: "SIGTERM" }),
    killed: true,
    isOutputWhole: true,
  },
  cutAfterItsExit: {
    printed: "password=a-secret-of-the-test\n",
    failure: null,
    killed: false,
    isOutputWhole: false,
  },
  none: { printed: "username=boros-bot\n", failure: null, killed: false, isOutputWhole: true },
  failed: {
    printed: "",
    failure: Object.assign(new Error("Command failed"), { code: 1 }),
    killed: false,
    isOutputWhole: undefined,
  },
} as const;

export type PlayedSecret = keyof typeof PLAYED;

export function playNextSecrets(secrets: readonly PlayedSecret[]): void {
  for (const secret of secrets) {
    const { printed, failure, killed, isOutputWhole } = PLAYED[secret];
    execFile.mockImplementationOnce(
      (_program: string, _words: string[], _options: object, answer: Answer) => {
        setImmediate(() => answer(failure, printed));
        return { killed, stdout: isOutputWhole === undefined ? null : { readableEnded: isOutputWhole } };
      },
    );
  }
}
