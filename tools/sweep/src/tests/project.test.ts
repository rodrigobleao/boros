import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withProjectOfRepository } from "../project.ts";
import { writeFixtureRepository } from "../testing/fixture-repository.ts";

describe("the project of a repository", () => {
  it("is closed once the work handed to it ends", () => {
    const fixture = writeFixtureRepository({ "packages/a/src/text.ts": "export const one = 1;\n" });
    try {
      const { root, project } = withProjectOfRepository(fixture.root, (repository) => repository);

      expect(() => project.program.getSourceFile(join(root, "packages/a/src/text.ts"))).toThrow();
    } finally {
      fixture.remove();
    }
  });
});
