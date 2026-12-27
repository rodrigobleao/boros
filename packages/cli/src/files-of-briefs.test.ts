import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FILES_OF_EACH_BRIEF } from "@boros/application";
import { describe, expect, it } from "vitest";

const inRepository = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const FOLDER_OF_STEP_TEXTS = "packages/cli/skills";

describe("the files that make each brief", () => {
  it.each(Object.entries(FILES_OF_EACH_BRIEF))("are all in the repository: %s", (_brief, files) => {
    expect(files.filter((file) => !existsSync(inRepository(file)))).toEqual([]);
  });

  it("have every step text among them", () => {
    const stepTexts = readdirSync(inRepository(FOLDER_OF_STEP_TEXTS));
    const named: readonly string[] = Object.values(FILES_OF_EACH_BRIEF).flat();
    expect(stepTexts).toContain("review.md");
    expect(stepTexts.filter((name) => !named.includes(`${FOLDER_OF_STEP_TEXTS}/${name}`))).toEqual([]);
  });
});
