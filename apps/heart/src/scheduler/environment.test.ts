import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { environmentCode, freeDiskGb, freeDiskGbAt } from "./environment";

const failure = (message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), extra);

describe("environment errors", () => {
  it("recognises a full disk from its code", () => {
    expect(environmentCode(failure("no space", { code: "ENOSPC" }))).toBe("ENOSPC");
  });

  it("recognises a full disk from the message alone", () => {
    expect(
      environmentCode(failure("ENOSPC: no space left on device, open '/Users/x/.boros/transcripts/a'")),
    ).toBe("ENOSPC");
  });

  it.each(["ENOMEM", "EMFILE", "ENFILE", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH"])(
    "recognises %s",
    (code) => {
      expect(environmentCode(failure(`${code}: failed`, { code }))).toBe(code);
    },
  );

  it("finds the code in the error's cause", () => {
    const e = failure("fetch failed", { cause: failure("read ECONNRESET", { code: "ECONNRESET" }) });
    expect(environmentCode(e)).toBe("ECONNRESET");
  });

  it("treats a permission error on a temporary path as the machine's", () => {
    const path = join(tmpdir(), "x", "file");
    expect(
      environmentCode(failure(`EACCES: permission denied, open '${path}'`, { code: "EACCES", path })),
    ).toBe("EACCES");
  });

  it("treats a permission error outside temporary paths as boros's own", () => {
    expect(
      environmentCode(
        failure("EACCES: permission denied, open '/Users/x/.boros/status/a'", { code: "EACCES" }),
      ),
    ).toBeNull();
  });

  it("treats other errors as boros's own", () => {
    expect(
      environmentCode(failure("Path is a directory: rm returned EISDIR /x", { code: "EISDIR" })),
    ).toBeNull();
    expect(environmentCode(failure("Cannot read properties of undefined"))).toBeNull();
    expect(environmentCode("boom")).toBeNull();
  });
});

describe("free disk space", () => {
  it("reads the volume of the nearest existing folder", () => {
    const free = freeDiskGbAt(join(tmpdir(), "does", "not", "exist"));
    expect(free).not.toBeNull();
    expect(free).toBeGreaterThan(0);
  });

  it("takes the least free volume and ignores unreadable ones", () => {
    const volumes: Record<string, number | null> = { a: 12, b: 3, c: null };
    const at = (p: string) => volumes[p] ?? null;
    expect(freeDiskGb(["a", "b", "c"], at)).toBe(3);
    expect(freeDiskGb(["c"], at)).toBeNull();
  });
});
