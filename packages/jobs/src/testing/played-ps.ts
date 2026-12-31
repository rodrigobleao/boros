import { vi } from "vitest";

export const execFile = vi.fn();

type Failure = Error & { readonly code?: string | number | null; readonly signal?: string };
type Answer = (failure: Failure | null, rows: string) => void;

type PlayedPs = {
  readonly pid?: number;
  readonly rows?: string;
  readonly failure?: Failure | null;
  readonly killed?: boolean;
  readonly isOutputWhole?: boolean;
  readonly hasOutput?: boolean;
};

export const failureOfPs = (message: string, parts: object = {}): Failure =>
  Object.assign(new Error(message), parts);

export function answerNextPsWith(played: PlayedPs): void {
  const {
    pid = 4300,
    rows = "",
    failure = null,
    killed = false,
    isOutputWhole = true,
    hasOutput = true,
  } = played;
  execFile.mockImplementationOnce((_program: string, _args: string[], _options: object, answer: Answer) => {
    setImmediate(() => answer(failure, rows));
    return { pid, killed, stdout: hasOutput ? { readableEnded: isOutputWhole } : undefined };
  });
}

export const CUT_ANSWERS: readonly (PlayedPs & { readonly how: string })[] = [
  { how: "with no error and an empty text", killed: true, isOutputWhole: false },
  { how: "with no error and a part of the text", isOutputWhole: false },
  { how: "with exit 1", killed: true, failure: failureOfPs("Command failed", { code: 1 }) },
  { how: "with its signal", killed: true, failure: failureOfPs("Command failed", { signal: "SIGTERM" }) },
];
