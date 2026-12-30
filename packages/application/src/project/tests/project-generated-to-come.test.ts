import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project.ts";

const shop = { id: "shop", organization: "acme", repository: "/repositories/shop.git" };
const marked = (path: string) => ({ path, toCome: true });
const readWith = (...generated: unknown[]) => ProjectConfigSchema.safeParse({ ...shop, generated });

describe("a file that a program makes, marked in the project file as one that is to come", () => {
  it("is read as the same plain path as without the mark, in its place", () => {
    const plain = ProjectConfigSchema.parse({ ...shop, generated: ["a.lock", "web/b.lock", "c.lock"] });
    const read = ProjectConfigSchema.parse({
      ...shop,
      generated: ["a.lock", marked("web/b.lock"), "c.lock"],
    });
    expect(read.generated).toStrictEqual(plain.generated);
    expect(read).toStrictEqual({ ...plain, generatedToCome: ["web/b.lock"] });
  });

  it("is the only thing that adds a key to the project that was read", () => {
    expect(ProjectConfigSchema.parse({ ...shop, generated: ["a.lock"] })).not.toHaveProperty(
      "generatedToCome",
    );
    expect(ProjectConfigSchema.parse(shop)).not.toHaveProperty("generatedToCome");
  });

  it("is said with the mark alone: the key that boros keeps the marked paths in is refused in the file", () => {
    const refused = ProjectConfigSchema.safeParse({ ...shop, generatedToCome: ["a.lock"] });
    expect(refused.error?.issues).toEqual([
      expect.objectContaining({ code: "unrecognized_keys", keys: ["generatedToCome"], path: [] }),
    ]);
  });

  it.each([
    [
      "/pnpm-lock.yaml",
      "A file that a program makes is named from the root of the repository, with no / first.",
    ],
    [
      "web/../pnpm-lock.yaml",
      "A file that a program makes is inside the repository: its path has no .. part.",
    ],
  ])("is refused when it is %s, and the refusal says why and where", (path, message) => {
    expect(readWith("ok.lock", marked(path)).error?.issues).toEqual([
      expect.objectContaining({ message, path: ["generated", 1, "path"] }),
    ]);
  });

  it("is refused when it is empty or longer than a system takes", () => {
    expect(readWith(marked("")).success).toBe(false);
    expect(readWith(marked("a".repeat(1_024))).success).toBe(true);
    expect(readWith(marked("a".repeat(1_025))).success).toBe(false);
  });

  it("is refused with a key beside the two, which the refusal names", () => {
    expect(readWith({ path: "a.lock", toCome: true, note: "x" }).error?.issues).toEqual([
      expect.objectContaining({ code: "unrecognized_keys", keys: ["note"], path: ["generated", 0] }),
    ]);
  });

  it("counts among the 20 that a project may name", () => {
    const paths = Array.from({ length: 21 }, (_, index) => marked(`lock-${index}.json`));
    expect(readWith(...paths.slice(0, 20)).success).toBe(true);
    expect(readWith(...paths).success).toBe(false);
  });

  it.each([{ path: "a.lock", toCome: false }, { path: "a.lock" }, 3])(
    "is refused in another form, with the two that it may have: %j",
    (entry) => {
      expect(readWith(entry).error?.issues).toEqual([
        expect.objectContaining({
          message: "A pattern is a text, or { path: <the text>, toCome: true } when its files are to come.",
          path: ["generated", 0],
        }),
      ]);
    },
  );
});
