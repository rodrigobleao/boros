import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (...handed: unknown[]) => void;

let handlers: Map<unknown, Handler>;
let written: { readonly output: string; readonly whenItIsOut: unknown }[];

const catchWritesTo = (output: "stdout" | "stderr") =>
  vi.spyOn(process[output], "write").mockImplementation((...asked: unknown[]) => {
    written.push({ output, whenItIsOut: asked.at(-1) });
    return true;
  });

function letLastWriteOut(): void {
  const { whenItIsOut } = written.at(-1) ?? {};
  if (typeof whenItIsOut !== "function") throw new Error("Nobody waits for that write.");
  whenItIsOut();
}

beforeEach(() => {
  handlers = new Map();
  written = [];
  vi.resetModules();
  vi.spyOn(process, "once").mockImplementation((signal: unknown, handler: Handler) => {
    handlers.set(signal, handler);
    return process;
  });
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`The process ended with ${code ?? "the code that was set"}.`);
  });
  catchWritesTo("stdout");
  catchWritesTo("stderr");
});
afterEach(() => vi.restoreAllMocks());

describe("a process whose command is done", () => {
  it.each(["SIGTERM", "SIGINT"])("ends itself after %s, once all it printed is out", async (signal) => {
    const { endProcessIfToldToStop, waitForSignalToStop } = await import("../stop.ts");
    const told = waitForSignalToStop();
    handlers.get(signal)?.();
    await told;

    endProcessIfToldToStop();

    expect(written).toMatchObject([{ output: "stderr" }]);
    letLastWriteOut();
    expect(written).toMatchObject([{ output: "stderr" }, { output: "stdout" }]);
    expect(letLastWriteOut).toThrow("The process ended with the code that was set.");
  });

  it("is left to end by itself when no signal came, also when it waited for one", async () => {
    const { endProcessIfToldToStop, waitForSignalToStop } = await import("../stop.ts");
    void waitForSignalToStop();

    endProcessIfToldToStop();

    expect(written).toEqual([]);
  });
});
