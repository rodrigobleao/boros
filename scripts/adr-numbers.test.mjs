import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { duplicateNumbers, main } from "./adr-numbers.mjs";

describe("ADR numbers", () => {
  const root = mkdtempSync(join(tmpdir(), "boros-adr-numbers-"));
  after(() => rmSync(root, { recursive: true, force: true }));

  it("finds the numbers two files share, ignoring other files", () => {
    assert.deepEqual(
      duplicateNumbers(["0001-a.md", "0062-b.md", "0062-a.md", "README.md", "0003-c.txt", "0001-a.md.orig"]),
      [{ number: "0062", files: ["0062-a.md", "0062-b.md"] }],
    );
  });

  it("passes when every number is unique", () => {
    mkdirSync(join(root, "ok/docs/adr"), { recursive: true });
    for (const f of ["0000-template.md", "0001-a.md", "0002-b.md"])
      writeFileSync(join(root, "ok/docs/adr", f), "");
    main(["check"], join(root, "ok"));
  });

  it("fails naming the files when two ADRs share a number", () => {
    mkdirSync(join(root, "dup/docs/adr"), { recursive: true });
    for (const f of ["0001-a.md", "0002-b.md", "0002-c.md"]) writeFileSync(join(root, "dup/docs/adr", f), "");
    assert.throws(() => main(["check"], join(root, "dup")), /0002: 0002-b\.md, 0002-c\.md/);
  });

  it("exits with an error from the command line, as pnpm lint runs it", () => {
    const script = fileURLToPath(new URL("./adr-numbers.mjs", import.meta.url));
    assert.throws(() => execFileSync("node", [script, "check"], { cwd: join(root, "dup"), stdio: "pipe" }));
    execFileSync("node", [script, "check"], { cwd: join(root, "ok"), stdio: "pipe" });
  });

  it("holds for this repository's decision log", () => {
    main(["check"], fileURLToPath(new URL("..", import.meta.url)));
  });
});
