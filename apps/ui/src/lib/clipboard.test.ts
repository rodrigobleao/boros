import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcement, CopyStore, copyLabel } from "./clipboard";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const store = (write = vi.fn(async (_: string) => {})) => ({ write, copies: new CopyStore(write) });

describe("copying", () => {
  it("puts exactly the given text on the clipboard", async () => {
    const { copies, write } = store();
    await copies.copy("a", "const x = 1;\n");
    expect(write).toHaveBeenCalledWith("const x = 1;\n");
  });

  it("reads 'Copied' on that button only, and announces it", async () => {
    const { copies } = store();
    await copies.copy("a", "x");
    expect(copyLabel(copies.snapshot(), "a")).toBe("Copied");
    expect(copyLabel(copies.snapshot(), "b")).toBe("Copy");
    expect(announcement(copies.snapshot())).toBe("Copied");
  });

  it("returns to 'Copy' after 2 s", async () => {
    const { copies } = store();
    await copies.copy("a", "x");
    vi.advanceTimersByTime(1999);
    expect(copyLabel(copies.snapshot(), "a")).toBe("Copied");
    vi.advanceTimersByTime(1);
    expect(copyLabel(copies.snapshot(), "a")).toBe("Copy");
    expect(announcement(copies.snapshot())).toBe("");
  });

  it("gives the latest copy its full 2 s", async () => {
    const { copies } = store();
    await copies.copy("a", "x");
    vi.advanceTimersByTime(1500);
    await copies.copy("b", "y");
    vi.advanceTimersByTime(1500);
    expect(copyLabel(copies.snapshot(), "b")).toBe("Copied");
  });

  it("says when the clipboard refused, and logs why without the text", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { copies } = store(
      vi.fn(async () => {
        throw new Error("denied");
      }),
    );
    await copies.copy("a", "secret text");
    expect(copyLabel(copies.snapshot(), "a")).toBe("Copy failed");
    expect(announcement(copies.snapshot())).toBe("Copy failed");
    expect(String(log.mock.calls[0])).toContain("denied");
    expect(String(log.mock.calls[0])).not.toContain("secret text");
  });

  it("tells its subscribers about each change", async () => {
    const { copies } = store();
    const listener = vi.fn();
    copies.subscribe(listener);
    await copies.copy("a", "x");
    vi.advanceTimersByTime(2000);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
