import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { git } from "./git.ts";

describe("a call to git", () => {
  it("is ended when it takes longer than it may, and answers that it failed", async () => {
    // This command reads what it is given until that ends, and nothing ever ends it here.
    const waiting = await git(tmpdir(), ["hash-object", "--stdin"], undefined, {}, 300);
    expect(waiting.ok).toBe(false);
  });

  it("may print far more than a megabyte", async () => {
    const big = await git(tmpdir(), ["-c", "alias.much=!head -c 3000000 /dev/zero | tr '\\0' x", "much"]);
    expect(big.ok).toBe(true);
    expect(big.output).toHaveLength(3_000_000);
  });
});
