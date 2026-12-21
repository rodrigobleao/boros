import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { idText } from "../testing/arbitraries.ts";
import { OrganizationIdSchema, type ProjectId, ProjectIdSchema } from "./ids.ts";

describe("an id", () => {
  it("is accepted when it has the documented shape", async () => {
    await fc.assert(
      fc.property(idText, (raw) => {
        expect(ProjectIdSchema.safeParse(raw).success).toBe(true);
      }),
    );
  });

  it("is refused when it holds a character outside letters, digits, dash and underscore", async () => {
    const withForbiddenCharacter = fc
      .tuple(idText, fc.constantFrom(" ", "/", ".", "#", ":", "\n"), idText)
      .map(([before, forbidden, after]) => `${before}${forbidden}${after}`);
    await fc.assert(
      fc.property(withForbiddenCharacter, (raw) => {
        expect(ProjectIdSchema.safeParse(raw).success).toBe(false);
      }),
    );
  });

  it("is refused when it is empty, starts with a dash, or is longer than 64 characters", () => {
    for (const raw of ["", "-leading-dash", "_leading-underscore", "a".repeat(65)]) {
      expect(OrganizationIdSchema.safeParse(raw).success).toBe(false);
    }
  });

  it("is accepted at exactly 64 characters", () => {
    expect(OrganizationIdSchema.safeParse("a".repeat(64)).success).toBe(true);
  });

  it("of one kind is not accepted where another kind is expected, at compile time", () => {
    const organization = OrganizationIdSchema.parse("acme");
    // @ts-expect-error An organization id is not a project id, although both are strings.
    const project: ProjectId = organization;
    expect(project).toBe("acme");
  });
});
