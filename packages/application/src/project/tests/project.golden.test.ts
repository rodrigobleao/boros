import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProjectConfigSchema } from "../project.ts";
import golden from "./project.golden.json" with { type: "json" };

/**
 * The shape of the project file as a person writes it: a key with a default may be left out. The
 * `.refine` checks cannot be shown in JSON Schema, so zod writes nothing for them.
 */
function writtenShape(): unknown {
  const document = z.toJSONSchema(ProjectConfigSchema, { io: "input", unrepresentable: "any" });
  return JSON.parse(JSON.stringify(document));
}

describe("the shape of the project file", () => {
  it("is the one in project.golden.json", () => {
    const shape = writtenShape();
    expect(
      shape,
      [
        "The shape of the project file changed.",
        "Renaming or removing a key breaks the project files that people have already written, which a",
        "later version of boros must still read. If the change is meant, write the new document below",
        "into packages/application/src/project/tests/project.golden.json in the same change, then run `pnpm format`.",
        "",
        JSON.stringify(shape, null, 2),
      ].join("\n"),
    ).toStrictEqual(golden);
  });
});
