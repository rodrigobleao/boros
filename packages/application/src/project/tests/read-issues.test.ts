import { describe, expect, it } from "vitest";
import { TEST_PROJECT } from "../../testing/projects.ts";
import { ProjectConfigSchema } from "../project.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-over"] };
const withIssues = (issues: unknown) => ProjectConfigSchema.safeParse({ ...TEST_PROJECT, remote, issues });

describe("the reading of the open issues of a project", () => {
  const place = { repository: "acme/shop", label: "boros", authors: ["ana"] };
  const readOf = (read: unknown) => withIssues({ ...place, read });

  it("is asked for by its key alone, at 40 issues a day, and by no older file", () => {
    expect(readOf({}).data?.issues?.read).toEqual({ perDay: 40 });
    expect(withIssues(place).data?.issues).toEqual(place);
  });

  it("takes from 1 to 200 issues a day, and no key that it does not know", () => {
    for (const perDay of [1, 200]) expect(readOf({ perDay }).data?.issues?.read).toEqual({ perDay });
    for (const perDay of [0, 201, 1.5, "40"]) expect(readOf({ perDay }).success).toBe(false);
    expect(readOf({ perday: 3 }).success).toBe(false);
    expect(readOf(true).success).toBe(false);
  });
});
