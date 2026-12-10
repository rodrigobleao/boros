import { describe, expect, it } from "vitest";
import { parseScope, scopesOverlap } from "./scope";

const overlap = (a: string, b: string) => scopesOverlap(parseScope(a, "boros"), parseScope(b, "boros"));

describe("scopesOverlap with a wildcard in a file name (FIX-150)", () => {
  it("keeps a file-name pattern off the other files of its folder", () => {
    expect(overlap("apps/heart/vitest*.config.ts", "apps/heart/src/git.ts")).toBe(false);
    expect(overlap("apps/heart/src/git.ts", "apps/heart/vitest*.config.ts")).toBe(false);
  });

  it("overlaps a file the pattern matches and no other file of the folder", () => {
    expect(
      overlap("apps/heart/src/heart/priority*.test.ts", "apps/heart/src/heart/priority-levels.test.ts"),
    ).toBe(true);
    expect(overlap("apps/heart/src/heart/priority*.test.ts", "apps/heart/src/heart/cards.ts")).toBe(false);
  });

  it("matches a wildcard at the start of a file name", () => {
    expect(overlap("docs/adr/*-x.md", "docs/adr/0010-y.md")).toBe(false);
    expect(overlap("docs/adr/*-x.md", "docs/adr/0010-x.md")).toBe(true);
  });

  it("overlaps two patterns that can match the same name", () => {
    expect(overlap("src/a*.ts", "src/*b.ts")).toBe(true);
    expect(overlap("src/a?.ts", "src/ab.ts")).toBe(true);
    expect(overlap("src/a*.ts", "src/b*.ts")).toBe(false);
  });

  it("overlaps a folder with a pattern inside it", () => {
    expect(overlap("apps/heart", "apps/heart/vitest*.config.ts")).toBe(true);
    expect(overlap("apps/heart/**", "apps/heart/vitest*.config.ts")).toBe(true);
  });

  it("keeps `**`, bare `*` and other glob syntax conservative", () => {
    expect(overlap("src/**/*.ts", "src/auth/x.md")).toBe(true);
    expect(overlap("src/*/a.ts", "src/x/b.ts")).toBe(true);
    expect(overlap("src/{a,b}.ts", "src/c.ts")).toBe(true);
    expect(overlap("src/[ab].ts", "src/c.ts")).toBe(true);
  });

  it("never overlaps scopes of different repositories", () => {
    expect(overlap("api:src/a*.ts", "src/ab.ts")).toBe(false);
  });
});
