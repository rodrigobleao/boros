import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROCESS_LIST_TIMEOUT_MS } from "../constants.ts";
import { ownStart } from "../process-table.ts";

vi.mock("node:fs", async (actual) => ({
  ...(await actual<object>()),
  existsSync: () => false,
}));

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFileSync: vi.fn(),
}));

const ps = vi.mocked(execFileSync);
afterEach(() => ps.mockReset());

describe("the start of this process, on a system that keeps no /proc", () => {
  it("is what ps prints of it, asked by its whole path, in plain English and within a time limit", () => {
    ps.mockReturnValue("S    Thu Dec 24 10:00:00 2026\n");

    expect(ownStart()).toBe("Thu Dec 24 10:00:00 2026");
    expect(ps).toHaveBeenCalledExactlyOnceWith(
      "/bin/ps",
      ["-o", "stat=,lstart=", "-p", String(process.pid)],
      expect.objectContaining({
        env: expect.objectContaining({ LC_ALL: "C" }),
        timeout: PROCESS_LIST_TIMEOUT_MS,
      }),
    );
  });

  it("fails when ps says nothing of it", () => {
    ps.mockReturnValue("");
    expect(() => ownStart()).toThrow("does not say when this process started");
  });
});
