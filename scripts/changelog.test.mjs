import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { main, parseFragment, release, unreleased } from "./changelog.mjs";

const HEAD = "# Brain changelog\n\nIntro.\n\n";
const OLD = "## [1.0.0] - 2026-12-03\n\n### Added\n- Constitution.\n";

describe("brain changelog fragments", () => {
  it("merges fragments by section in Keep a Changelog order", () => {
    const text = unreleased([
      { name: "B-2.md", text: "### Fixed\n- b fixed\n\n### Added\n- b added\n" },
      { name: "A-1.md", text: "### Added\n- a added\n  continued\n" },
    ]);
    assert.equal(text, "### Added\n- a added\n  continued\n- b added\n\n### Fixed\n- b fixed");
  });

  it("puts a release above the previous version", () => {
    const out = release(HEAD + OLD, [{ name: "A-1.md", text: "### Changed\n- a\n" }], "1.1.0", "2026-12-08");
    assert.equal(out, `${HEAD}## [1.1.0] - 2026-12-08\n\n### Changed\n- a\n\n${OLD}`);
  });

  it("rejects an unknown section", () => {
    assert.throws(
      () => parseFragment("### Improved\n- x\n", "A-1.md"),
      /A-1.md:1: unknown section "Improved"/,
    );
  });

  it("rejects an entry before any section", () => {
    assert.throws(() => parseFragment("- x\n", "A-1.md"), /A-1.md:1: an entry before any/);
  });

  it("rejects a version already released", () => {
    assert.throws(
      () => release(HEAD + OLD, [{ name: "A.md", text: "### Added\n- a\n" }], "1.0.0", "2026-12-08"),
      /already in the changelog/,
    );
  });

  it("rejects a release without fragments", () => {
    assert.throws(() => release(HEAD + OLD, [], "1.1.0", "2026-12-08"), /no fragments/);
  });

  describe("release command", () => {
    const brain = mkdtempSync(join(tmpdir(), "boros-changelog-"));
    after(() => rmSync(brain, { recursive: true, force: true }));

    it("writes the version and removes the fragments it released, keeping the README", () => {
      mkdirSync(join(brain, "changelog.d"));
      writeFileSync(join(brain, "CHANGELOG.md"), HEAD + OLD);
      writeFileSync(join(brain, "changelog.d", "README.md"), "how to\n");
      writeFileSync(join(brain, "changelog.d", "A-1.md"), "### Added\n- a\n");
      main(["release", "1.1.0", "2026-12-08"], brain);
      assert.match(
        readFileSync(join(brain, "CHANGELOG.md"), "utf8"),
        /## \[1\.1\.0\] - 2026-12-08\n\n### Added\n- a\n/,
      );
      assert.deepEqual(readdirSync(join(brain, "changelog.d")), ["README.md"]);
    });
  });
});
